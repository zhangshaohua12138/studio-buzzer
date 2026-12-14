/* 数据层适配器 · 现场抢答计分屏
 *
 * 业务代码只调 BuzzerStore，不直接碰 localStorage / fetch。
 * 两套实现：
 *   local  —— localStorage，key 形如 studio-buzzer-<sessionId>:<key>
 *   remote —— REST，见文件末尾的接口约定
 *
 * 开关：window.STUDIO_STORE_MODE = "local"（默认）| "remote"
 *       window.STUDIO_API = "/api"（默认）
 * remote 请求失败时自动回退 local，并通过 onStatus 通知界面。
 */
(function(){
  "use strict";

  var TOOL = "buzzer";
  var PREFIX = "studio-buzzer-";
  var META_KEY = PREFIX + "meta";

  var listeners = [];
  var remoteDown = false;
  // 现场多设备用同一链接打开时，可用查询参数覆盖：?store=remote&api=http://192.168.1.10:8787/api&session=s1
  var params = (function(){
    try { return new URLSearchParams(window.location.search); } catch (e){ return null; }
  })();
  function param(name){
    if (!params) return "";
    var v = params.get(name);
    return v == null ? "" : String(v).trim();
  }
  var requested = String((param("store") || window.STUDIO_STORE_MODE) || "local").toLowerCase() === "remote" ? "remote" : "local";
  if (param("api")) window.STUDIO_API = param("api");

  function ls(){
    try { return window.localStorage; } catch (e){ return null; }
  }
  function safeParse(raw, fb){
    try { return raw == null ? fb : JSON.parse(raw); } catch (e){ return fb; }
  }
  function uid(){
    return "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function clone(o){
    if (o == null) return o;
    try { return JSON.parse(JSON.stringify(o)); } catch (e){ return o; }
  }
  function nowIso(){ return new Date().toISOString(); }

  /* ---------- 场次（session） ---------- */
  function readMeta(){
    var st = ls();
    var m = st ? safeParse(st.getItem(META_KEY), null) : null;
    if (!m || typeof m !== "object") m = {};
    if (!m.sessionId){
      m.sessionId = "s" + new Date().toISOString().slice(0, 10).replace(/-/g, "");
    }
    return m;
  }
  function writeMeta(m){
    var st = ls();
    if (!st) return;
    try { st.setItem(META_KEY, JSON.stringify(m)); } catch (e){}
  }
  var meta = readMeta();
  // 同一场活动多台设备用 ?session=s20261214 对齐场次
  var wantSession = String(param("session") || window.STUDIO_SESSION || "").trim().slice(0, 40);
  if (wantSession) meta.sessionId = wantSession;
  writeMeta(meta);

  function sessionId(){ return meta.sessionId; }
  function setSession(id){
    var clean = String(id || "").trim().slice(0, 40);
    if (!clean) return sessionId();
    meta.sessionId = clean;
    writeMeta(meta);
    emit();
    return meta.sessionId;
  }
  function keyOf(k){ return PREFIX + sessionId() + ":" + k; }

  /* ---------- 状态 ---------- */
  function apiBase(){
    return String(window.STUDIO_API || "/api").replace(/\/+$/, "") + "/" + TOOL;
  }
  function active(){ return requested === "remote" && !remoteDown ? "remote" : "local"; }
  function status(){
    var m = active();
    return {
      tool: TOOL,
      mode: m,
      requested: requested,
      connected: m === "remote",
      sessionId: sessionId(),
      label: m === "remote" ? "已连接" : (requested === "remote" ? "本地模式 · 服务端不可用" : "本地模式")
    };
  }
  function emit(){
    var s = status();
    listeners.slice().forEach(function(fn){
      try { fn(s); } catch (e){}
    });
  }
  function onStatus(fn){
    if (typeof fn !== "function") return function(){};
    listeners.push(fn);
    try { fn(status()); } catch (e){}
    return function(){
      var i = listeners.indexOf(fn);
      if (i > -1) listeners.splice(i, 1);
    };
  }

  /* ---------- local 实现 ---------- */
  var local = {
    get: function(key){
      var st = ls();
      return Promise.resolve(st ? safeParse(st.getItem(keyOf(key)), null) : null);
    },
    set: function(key, val){
      var st = ls();
      if (!st) return Promise.resolve(false);
      try {
        st.setItem(keyOf(key), JSON.stringify(val));
        return Promise.resolve(true);
      } catch (e){ return Promise.resolve(false); }
    },
    list: function(collection){
      return local.get(collection).then(function(v){ return Array.isArray(v) ? v : []; });
    },
    push: function(collection, item){
      return local.list(collection).then(function(arr){
        var it = clone(item) || {};
        if (!it.id) it.id = uid();
        if (!it.createdAt) it.createdAt = nowIso();
        arr.push(it);
        return local.set(collection, arr).then(function(){ return it; });
      });
    },
    remove: function(collection, id){
      return local.list(collection).then(function(arr){
        var next = arr.filter(function(x){ return String(x.id) !== String(id); });
        return local.set(collection, next).then(function(){ return next.length !== arr.length; });
      });
    },
    clear: function(){
      var st = ls();
      if (!st) return Promise.resolve(true);
      var pre = PREFIX + sessionId() + ":";
      var keys = [];
      for (var i = 0; i < st.length; i++){
        var k = st.key(i);
        if (k && k.indexOf(pre) === 0) keys.push(k);
      }
      keys.forEach(function(k){ st.removeItem(k); });
      return Promise.resolve(true);
    }
  };

  /* ---------- remote 实现 ---------- */
  function qs(params){
    return Object.keys(params).map(function(k){
      return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
    }).join("&");
  }
  function request(path, opts){
    var init = {
      method: (opts && opts.method) || "GET",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      cache: "no-store"
    };
    if (opts && opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return fetch(apiBase() + path, init).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (res.status === 204) return null;
      return res.json().catch(function(){ return null; });
    });
  }

  var remote = {
    /* 状态文档一次性取回，按 key 取值 */
    get: function(key){
      return request("/state?" + qs({ session: sessionId() })).then(function(data){
        var doc = data && (data.state || data.data) || {};
        return doc[key] === undefined ? null : doc[key];
      });
    },
    set: function(key, val){
      return request("/state", {
        method: "PUT",
        body: { session: sessionId(), key: key, value: val }
      }).then(function(){ return true; });
    },
    list: function(collection){
      return request("/items?" + qs({ collection: collection, session: sessionId() })).then(function(data){
        var items = data && (data.items || data.data);
        return Array.isArray(items) ? items : [];
      });
    },
    push: function(collection, item){
      return request("/items", {
        method: "POST",
        body: { session: sessionId(), collection: collection, item: clone(item) || {} }
      }).then(function(data){
        var it = data && (data.item || data.data);
        return it && it.id ? it : (item || {});
      });
    },
    remove: function(collection, id){
      return request("/items/" + encodeURIComponent(id) + "?" + qs({ collection: collection, session: sessionId() }), {
        method: "DELETE"
      }).then(function(){ return true; });
    },
    clear: function(){
      return request("/state?" + qs({ session: sessionId() }), { method: "DELETE" })
        .then(function(){ return request("/items?" + qs({ session: sessionId() }), { method: "DELETE" }); })
        .then(function(){ return true; });
    }
  };

  /* ---------- 统一出口：remote 失败即回落 local ---------- */
  function guard(remoteCall, localCall){
    if (active() !== "remote") return localCall();
    return remoteCall().catch(function(){
      remoteDown = true;
      emit();
      return localCall();
    });
  }

  function get(key){ return guard(function(){ return remote.get(key); }, function(){ return local.get(key); }); }
  function set(key, val){ return guard(function(){ return remote.set(key, val); }, function(){ return local.set(key, val); }); }
  function list(collection){ return guard(function(){ return remote.list(collection); }, function(){ return local.list(collection); }); }
  function push(collection, item){ return guard(function(){ return remote.push(collection, item); }, function(){ return local.push(collection, item); }); }
  function remove(collection, id){ return guard(function(){ return remote.remove(collection, id); }, function(){ return local.remove(collection, id); }); }
  function clear(){ return guard(function(){ return remote.clear(); }, function(){ return local.clear(); }); }

  window.BuzzerStore = {
    tool: TOOL,
    get: get,
    set: set,
    list: list,
    push: push,
    remove: remove,
    clear: clear,
    status: status,
    onStatus: onStatus,
    mode: active,
    session: sessionId,
    setSession: setSession
  };
})();

/* 服务端接口约定（remote 模式）
 *
 *   GET    <base>/buzzer/state?session=<sid>            -> { "state": { <key>: <value> } }
 *   PUT    <base>/buzzer/state                          <- { session, key, value }
 *   DELETE <base>/buzzer/state?session=<sid>            -> 清空该场次状态
 *   GET    <base>/buzzer/items?collection=<c>&session=  -> { "items": [ ... ] }
 *   POST   <base>/buzzer/items                          <- { session, collection, item } -> { "item": {...} }
 *   DELETE <base>/buzzer/items/<id>?collection=<c>&session=<sid>
 *   DELETE <base>/buzzer/items?session=<sid>            -> 清空该场次全部集合
 *
 * <base> 默认 /api，可用 window.STUDIO_API 覆盖。
 * item.id 由服务端或客户端生成，两侧都当作字符串处理。
 */