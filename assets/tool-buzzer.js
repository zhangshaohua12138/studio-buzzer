/* 现场抢答计分屏 · 逻辑
   状态机：idle 待开始 → open 抢答中 → locked 已抢到待判 → judged 已判分
           倒计时走完没人抢 → timeout；没开始就按 → 抢跑（扣分 + 本题禁答） */
(function(){
  "use strict";

  var STORE_KEY = "state";
  var COLLECTION = "rounds";
  var TEAM_COUNT = 6;
  var SEC_OPTIONS = [10, 20, 30];
  var DEFAULT_NAMES = ["一号台", "二号台", "三号台", "四号台", "五号台", "六号台"];

  var $ = function(id){ return document.getElementById(id); };
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }
  function clampInt(v, lo, hi, fb){
    var n = parseInt(v, 10);
    if (!isFinite(n)) n = fb;
    return Math.min(hi, Math.max(lo, n));
  }
  function pad2(n){ return n < 10 ? "0" + n : "" + n; }
  function stampName(){
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + "-" + pad2(d.getHours()) + pad2(d.getMinutes());
  }

  /* ---------- 数据 ---------- */
  function defaultTeams(){
    var out = [];
    for (var i = 0; i < TEAM_COUNT; i++) out.push({ id: "t" + (i + 1), name: DEFAULT_NAMES[i], score: 0, ban: false });
    return out;
  }
  function defaults(){
    return {
      teams: defaultTeams(),
      settings: { seconds: 20, right: 10, wrong: 5, penalty: 5, sound: true },
      round: 1,
      question: ""
    };
  }

  function normalize(o){
    var d = defaults();
    o = o && typeof o === "object" ? o : {};
    var st = o.settings && typeof o.settings === "object" ? o.settings : {};
    var teams = [];
    if (Array.isArray(o.teams)){
      o.teams.forEach(function(t, i){
        if (i >= TEAM_COUNT || !t) return;
        teams.push({
          id: "t" + (i + 1),
          name: String(t.name || "").slice(0, 10) || DEFAULT_NAMES[i],
          score: clampInt(t.score, -9999, 9999, 0),
          ban: false
        });
      });
    }
    while (teams.length < TEAM_COUNT){
      teams.push({ id: "t" + (teams.length + 1), name: DEFAULT_NAMES[teams.length], score: 0, ban: false });
    }
    return {
      teams: teams,
      settings: {
        seconds: SEC_OPTIONS.indexOf(parseInt(st.seconds, 10)) > -1 ? parseInt(st.seconds, 10) : 20,
        right: clampInt(st.right, 0, 100, 10),
        wrong: clampInt(st.wrong, 0, 100, 5),
        penalty: clampInt(st.penalty, 0, 100, 5),
        sound: st.sound !== false
      },
      round: clampInt(o.round, 1, 999, 1),
      question: String(o.question || "").slice(0, 60)
    };
  }

  var state = normalize(null);
  state.phase = "idle";
  state.winner = null;
  state.remaining = state.settings.seconds * 1000;
  state.deadline = 0;
  state.buzzMs = 0;
  state.history = [];

  var saveTimer = null;
  function persistNow(){
    BuzzerStore.set(STORE_KEY, {
      teams: state.teams.map(function(t){ return { name: t.name, score: t.score }; }),
      settings: state.settings,
      round: state.round,
      question: state.question
    });
  }
  // 200ms 合并连续改分；标签页切走或关闭时立刻落盘，避免丢最后一笔
  function save(){
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 200);
  }
  function flushSave(){
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    persistNow();
  }

  function byId(id){
    for (var i = 0; i < state.teams.length; i++) if (state.teams[i].id === id) return state.teams[i];
    return null;
  }
  function sortedTeams(){
    return state.teams.slice().sort(function(a, b){ return b.score - a.score; });
  }
  function roundRecords(){
    return state.history.filter(function(r){ return r.round === state.round; });
  }

  /* ---------- 提示音（WebAudio 合成，不引外部音频） ---------- */
  var actx = null;
  function audio(){
    if (!state.settings.sound) return null;
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!actx){
      try { actx = new C(); } catch (e){ return null; }
    }
    if (actx.state === "suspended" && actx.resume) actx.resume();
    return actx;
  }
  function tone(freq, dur, type, when, vol){
    var c = audio();
    if (!c) return;
    var t0 = c.currentTime + (when || 0);
    var o = c.createOscillator(), g = c.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.12, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    g.connect(c.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.03);
  }
  function sound(kind){
    if (!state.settings.sound) return;
    if (kind === "buzz"){ tone(880, .10, "square", 0, .15); tone(1245, .16, "square", .10, .13); }
    else if (kind === "right"){ tone(660, .10, "triangle", 0, .14); tone(990, .18, "triangle", .10, .14); }
    else if (kind === "wrong"){ tone(200, .22, "sawtooth", 0, .12); tone(150, .30, "sawtooth", .16, .10); }
    else if (kind === "timeout"){ tone(440, .18, "sine", 0, .11); tone(330, .22, "sine", .18, .11); tone(220, .34, "sine", .38, .11); }
    else if (kind === "false"){ tone(160, .12, "square", 0, .14); tone(120, .18, "square", .14, .13); }
    else if (kind === "deny"){ tone(300, .07, "square", 0, .07); }
    else if (kind === "start"){ tone(620, .09, "sine", 0, .10); }
  }

  /* ---------- 渲染 ---------- */
  function renderTeams(){
    var box = $("teams");
    if (!box) return;
    box.innerHTML = state.teams.map(function(t, i){
      var cls = "buz-team";
      if (state.winner === t.id) cls += " hit";
      else if (state.winner) cls += " off";
      if (t.ban) cls += " ban";
      return '<button type="button" class="' + cls + '" data-team="' + t.id + '">' +
        '<span class="no">' + (i + 1) + '</span>' +
        '<span class="nm">' + esc(t.name) + '</span>' +
        '<span class="sc">' + t.score + '</span>' +
        '</button>';
    }).join("");
  }

  function renderEditor(){
    var box = $("teamEditor");
    if (!box) return;
    box.innerHTML = state.teams.map(function(t, i){
      return '<div class="buz-row">' +
        '<span class="no">' + (i + 1) + '</span>' +
        '<input type="text" data-team="' + t.id + '" data-f="name" value="' + esc(t.name) + '" maxlength="10" aria-label="第 ' + (i + 1) + ' 组名称">' +
        '<input class="sc" type="text" inputmode="numeric" data-team="' + t.id + '" data-f="score" value="' + t.score + '" aria-label="第 ' + (i + 1) + ' 组分数">' +
        '<span class="adj">' +
          '<button type="button" data-team="' + t.id + '" data-adj="-1" aria-label="减一分">−</button>' +
          '<button type="button" data-team="' + t.id + '" data-adj="1" aria-label="加一分">+</button>' +
        '</span>' +
        '</div>';
    }).join("");
    var count = $("teamCount");
    if (count) count.textContent = state.teams.length + " 组";
  }

  function syncScoreInputs(){
    var box = $("teamEditor");
    if (!box) return;
    [].slice.call(box.querySelectorAll("input.sc")).forEach(function(inp){
      var t = byId(inp.getAttribute("data-team"));
      if (t && document.activeElement !== inp) inp.value = t.score;
    });
  }

  function paintClock(){
    var el = $("timer");
    if (!el) return;
    var sec = Math.max(0, state.remaining) / 1000;
    el.textContent = sec.toFixed(1);
    el.classList.toggle("hot", state.phase === "open" && sec <= 5);
    el.classList.toggle("done", state.phase === "timeout" || state.phase === "locked" || state.phase === "judged");
  }

  function statusText(){
    if (state.phase === "open") return "抢答中";
    if (state.phase === "locked") return "已锁定 · 待判分";
    if (state.phase === "timeout") return "超时 · 无人抢答";
    if (state.phase === "judged") return "本题已判分";
    return "待开始";
  }

  function renderStatus(){
    var line = $("statusLine"), win = $("winner");
    if (line){
      line.textContent = statusText();
      line.className = "buz-status mono" +
        (state.phase === "open" ? " on" : (state.phase === "timeout" || state.phase === "judged" ? " warn" : ""));
    }
    if (win){
      var html = '<span class="mono">等待抢答</span>', cls = "buz-winner";
      if (state.phase === "locked" && state.winner){
        var t = byId(state.winner);
        html = '<b>' + esc(t ? t.name : "") + '</b> 抢答 · 用时 ' + (state.buzzMs / 1000).toFixed(2) + ' 秒';
        cls += " on";
      } else if (state.phase === "judged"){
        var rec = null;
        for (var i = state.history.length - 1; i >= 0; i--){
          if (state.history[i].round === state.round && state.history[i].kind !== "false"){ rec = state.history[i]; break; }
        }
        html = rec ? '<b>' + esc(rec.teamName) + '</b> ' + esc(rec.result) + ' · ' + (rec.delta > 0 ? "+" : "") + rec.delta + ' 分' : '<span class="mono">本题已判分</span>';
        cls += rec && rec.delta > 0 ? " on" : " warn";
      } else if (state.phase === "timeout"){
        html = '<span class="mono">本题超时，无人抢答</span>';
        cls += " warn";
      } else if (state.phase === "idle"){
        html = '<span class="mono">等待抢答 · 按空格开始计时</span>';
      }
      win.className = cls;
      win.innerHTML = html;
    }
  }

  function renderRound(){
    var tag = $("roundTag"), q = $("qText");
    if (tag) tag.textContent = "第 " + state.round + " 题";
    if (q) q.textContent = "第 " + state.round + " 题" + (state.question ? " · " + state.question : " · 点「开始计时」出题");
  }

  function renderButtons(){
    var start = $("startBtn"), right = $("rightBtn"), wrong = $("wrongBtn"), undo = $("undoBtn");
    if (start){
      start.textContent = state.phase === "open" ? "计时中" : (state.phase === "judged" || state.phase === "timeout" ? "重新出题" : "开始计时");
      start.disabled = state.phase === "open";
    }
    var canJudge = state.phase === "locked" && !!state.winner;
    if (right) right.disabled = !canJudge;
    if (wrong) wrong.disabled = !canJudge;
    if (undo) undo.disabled = roundRecords().length === 0;
    var rl = $("rightLbl"), wl = $("wrongLbl");
    if (rl) rl.textContent = "+" + state.settings.right;
    if (wl) wl.textContent = "−" + state.settings.wrong;
    var snd = $("soundBtn");
    if (snd){
      snd.textContent = "声音：" + (state.settings.sound ? "开" : "关");
      snd.setAttribute("aria-pressed", state.settings.sound ? "true" : "false");
    }
  }

  function renderHistory(){
    var body = $("histBody"), empty = $("histEmpty"), count = $("histCount");
    var rows = state.history.slice().sort(function(a, b){
      if (a.round !== b.round) return b.round - a.round;
      return (b.at || 0) - (a.at || 0);
    });
    if (count) count.textContent = state.history.length + " 条";
    if (empty) empty.hidden = rows.length > 0;
    if (!body) return;
    body.innerHTML = rows.map(function(r){
      var judgeCls = r.delta > 0 ? "ok" : (r.delta < 0 ? "bad" : "mute");
      return "<tr>" +
        "<td>" + r.round + "</td>" +
        "<td>" + esc(r.teamName || "—") + "</td>" +
        "<td class=\"num\">" + (r.ms ? (r.ms / 1000).toFixed(2) + "s" : "—") + "</td>" +
        "<td>" + esc(r.result) + "</td>" +
        "<td class=\"num " + judgeCls + "\">" + (r.delta > 0 ? "+" : "") + r.delta + "</td>" +
        "<td class=\"mute\">" + esc(r.question || "") + "</td>" +
        "</tr>";
    }).join("");
  }

  function renderAll(){
    renderTeams();
    renderStatus();
    renderRound();
    renderButtons();
    renderHistory();
    paintClock();
    syncScoreInputs();
  }

  /* ---------- 计时 ---------- */
  var tickId = null;
  function stopTimer(){
    if (tickId) clearInterval(tickId);
    tickId = null;
  }

  function startTimer(){
    if (state.phase === "open") return;
    state.phase = "open";
    state.winner = null;
    state.buzzMs = 0;
    state.remaining = state.settings.seconds * 1000;
    state.deadline = Date.now() + state.remaining;
    sound("start");
    renderAll();
    stopTimer();
    tickId = setInterval(function(){
      var left = state.deadline - Date.now();
      if (left <= 0){
        state.remaining = 0;
        stopTimer();
        onTimeout();
        return;
      }
      state.remaining = left;
      paintClock();
    }, 80);
  }

  function onTimeout(){
    state.phase = "timeout";
    sound("timeout");
    addRecord({ teamId: "", teamName: "—", ms: state.settings.seconds * 1000, result: "超时", delta: 0 });
    renderAll();
    save();
  }

  /* ---------- 抢答与判分 ---------- */
  function buzz(id){
    var t = byId(id);
    if (!t) return;

    if (t.ban){ sound("deny"); return; }

    if (state.phase === "open"){
      if (state.winner) return;
      state.winner = t.id;
      state.buzzMs = Math.max(0, state.settings.seconds * 1000 - state.remaining);
      state.phase = "locked";
      stopTimer();
      sound("buzz");
      renderAll();
      return;
    }

    if (state.phase === "idle" || state.phase === "judged" || state.phase === "timeout"){
      // 没开始计时就按 —— 抢跑：扣分、本题禁答
      t.ban = true;
      t.score -= state.settings.penalty;
      addRecord({
        kind: "false", teamId: t.id, teamName: t.name, ms: 0,
        result: "抢跑", delta: -state.settings.penalty
      });
      sound("false");
      renderAll();
      save();
      return;
    }

    // 已被别人抢到，锁定
    sound("deny");
  }

  function judge(kind){
    if (state.phase !== "locked" || !state.winner){
      sound("deny");
      return;
    }
    var t = byId(state.winner);
    if (!t) return;
    var delta = kind === "right" ? state.settings.right : -state.settings.wrong;
    t.score += delta;
    addRecord({
      teamId: t.id, teamName: t.name, ms: state.buzzMs,
      result: kind === "right" ? "正确" : "错误", delta: delta
    });
    state.phase = "judged";
    sound(kind === "right" ? "right" : "wrong");
    renderAll();
    save();
  }

  function nextRound(){
    stopTimer();
    state.round += 1;
    state.phase = "idle";
    state.winner = null;
    state.buzzMs = 0;
    state.remaining = state.settings.seconds * 1000;
    state.teams.forEach(function(t){ t.ban = false; });
    renderAll();
    save();
  }

  function undoRound(){
    var mine = roundRecords();
    if (!mine.length){
      sound("deny");
      return;
    }
    var roundNo = state.round;
    mine.forEach(function(r){
      var t = byId(r.teamId);
      if (t) t.score -= r.delta;
    });
    // 记录可能刚写入、id 还没回来，按 round 从集合里统一删一遍
    BuzzerStore.list(COLLECTION).then(function(items){
      return Promise.all((items || []).filter(function(it){
        return Number(it.round) === roundNo;
      }).map(function(it){ return BuzzerStore.remove(COLLECTION, it.id); }));
    }).catch(function(){});
    state.history = state.history.filter(function(r){ return r.round !== state.round; });
    state.teams.forEach(function(t){ t.ban = false; });
    state.phase = "idle";
    state.winner = null;
    state.buzzMs = 0;
    state.remaining = state.settings.seconds * 1000;
    stopTimer();
    sound("deny");
    renderAll();
    save();
  }

  function addRecord(rec){
    var item = {
      round: state.round,
      question: state.question,
      teamId: rec.teamId || "",
      teamName: rec.teamName || "—",
      ms: Math.round(rec.ms || 0),
      result: rec.result,
      delta: Math.round(rec.delta || 0),
      kind: rec.kind || "score",
      at: Date.now()
    };
    state.history.push(item);
    BuzzerStore.push(COLLECTION, item).then(function(saved){
      if (saved && saved.id) item.id = saved.id;
    });
  }

  /* ---------- 导出 ---------- */
  function csvCell(v){
    var s = String(v == null ? "" : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCsv(){
    var lines = [];
    lines.push(["场次", BuzzerStore.session()].map(csvCell).join(","));
    lines.push(["导出时间", new Date().toLocaleString("zh-CN")].map(csvCell).join(","));
    lines.push("");
    lines.push(["名次", "队伍", "分数"].map(csvCell).join(","));
    sortedTeams().forEach(function(t, i){
      lines.push([i + 1, t.name, t.score].map(csvCell).join(","));
    });
    lines.push("");
    lines.push(["题号", "抢答队伍", "用时(秒)", "判定", "得分变化", "题干"].map(csvCell).join(","));
    state.history.slice().sort(function(a, b){ return a.round - b.round; }).forEach(function(r){
      lines.push([
        r.round, r.teamName, r.ms ? (r.ms / 1000).toFixed(2) : "",
        r.result, r.delta, r.question || ""
      ].map(csvCell).join(","));
    });
    var blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "抢答记分-" + BuzzerStore.session() + "-" + stampName() + ".csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(function(){
      URL.revokeObjectURL(a.href);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 600);
  }

  function fillPrint(){
    var box = $("printSheet");
    if (!box) return;
    var rows = state.history.slice().sort(function(a, b){ return a.round - b.round; });
    var html = '<h1>现场抢答记分表</h1>' +
      '<div class="ps-meta">场次 ' + esc(BuzzerStore.session()) + ' · 共 ' + state.round + ' 题 · 打印于 ' +
      esc(new Date().toLocaleString("zh-CN")) + '</div>' +
      '<h2>队伍得分</h2>' +
      '<table><thead><tr><th>名次</th><th>队伍</th><th class="num">分数</th></tr></thead><tbody>' +
      sortedTeams().map(function(t, i){
        return '<tr><td>' + (i + 1) + '</td><td>' + esc(t.name) + '</td><td class="num">' + t.score + '</td></tr>';
      }).join("") +
      '</tbody></table>';
    if (rows.length){
      html += '<h2>轮次记录（' + rows.length + ' 条）</h2>' +
        '<table><thead><tr><th>题号</th><th>抢答</th><th>用时</th><th>判定</th><th class="num">得分</th><th>题干</th></tr></thead><tbody>' +
        rows.map(function(r){
          return '<tr><td>' + r.round + '</td><td>' + esc(r.teamName) + '</td><td>' +
            (r.ms ? (r.ms / 1000).toFixed(2) + ' 秒' : '—') + '</td><td>' + esc(r.result) +
            '</td><td class="num">' + (r.delta > 0 ? "+" : "") + r.delta + '</td><td>' + esc(r.question || "") + '</td></tr>';
        }).join("") +
        '</tbody></table>';
    }
    box.innerHTML = html;
  }

  /* ---------- 交互 ---------- */
  function bindStatus(){
    var badge = $("storeBadge"), note = $("sessionNote");
    BuzzerStore.onStatus(function(s){
      if (badge){
        badge.textContent = s.label;
        badge.classList.toggle("is-online", s.connected);
        badge.title = "数据存储：" + (s.connected ? "服务端" : "本机浏览器") + " · 场次 " + s.sessionId;
      }
      if (note) note.textContent = "场次 " + s.sessionId;
    });
  }

  function bindUI(){
    var start = $("startBtn");
    if (start) start.addEventListener("click", function(){ startTimer(); });

    var next = $("nextBtn");
    if (next) next.addEventListener("click", function(){ nextRound(); });

    var right = $("rightBtn");
    if (right) right.addEventListener("click", function(){ judge("right"); });

    var wrong = $("wrongBtn");
    if (wrong) wrong.addEventListener("click", function(){ judge("wrong"); });

    var undo = $("undoBtn");
    if (undo) undo.addEventListener("click", function(){ undoRound(); });

    var snd = $("soundBtn");
    if (snd) snd.addEventListener("click", function(){
      state.settings.sound = !state.settings.sound;
      if (state.settings.sound) sound("start");
      save();
      renderButtons();
    });

    var full = $("fullBtn");
    if (full) full.addEventListener("click", function(){
      var panel = $("buzMain");
      if (!document.fullscreenElement){
        if (panel && panel.requestFullscreen) panel.requestFullscreen().catch(function(){});
        else if (panel && panel.webkitRequestFullscreen) panel.webkitRequestFullscreen();
      } else if (document.exitFullscreen){
        document.exitFullscreen();
      }
    });
    document.addEventListener("fullscreenchange", function(){
      if (full) full.textContent = document.fullscreenElement ? "退出全屏" : "全屏";
    });

    var csv = $("csvBtn");
    if (csv) csv.addEventListener("click", function(){ exportCsv(); });

    var reset = $("resetBtn");
    if (reset) reset.addEventListener("click", function(){
      if (!confirm("重置比赛？分数、轮次和记录都会清空，队伍名称保留。")) return;
      stopTimer();
      var names = state.teams.map(function(t){ return t.name; });
      state.phase = "idle";
      state.winner = null;
      state.round = 1;
      state.question = "";
      state.buzzMs = 0;
      state.remaining = state.settings.seconds * 1000;
      state.teams.forEach(function(t, i){ t.score = 0; t.ban = false; t.name = names[i]; });
      state.history = [];
      BuzzerStore.list(COLLECTION).then(function(items){
        return Promise.all((items || []).map(function(it){ return BuzzerStore.remove(COLLECTION, it.id); }));
      }).catch(function(){});
      var q = $("qInput");
      if (q) q.value = "";
      renderEditor();
      renderAll();
      save();
    });

    // 号牌：事件委托，重建 DOM 不用重新绑定
    var teams = $("teams");
    if (teams) teams.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest("[data-team]") : null;
      if (btn) buzz(btn.getAttribute("data-team"));
    });

    // 右侧队伍编辑：改名 / 改分 / ±1
    var editor = $("teamEditor");
    if (editor){
      editor.addEventListener("input", function(e){
        var t = e.target;
        var team = byId(t.getAttribute("data-team"));
        if (!team) return;
        var f = t.getAttribute("data-f");
        if (f === "name"){
          team.name = t.value.slice(0, 10) || "未命名";
          renderTeams();
          save();
        } else if (f === "score"){
          var v = parseInt(String(t.value).replace(/[^\d-]/g, ""), 10);
          if (isFinite(v)){
            team.score = clampInt(v, -9999, 9999, 0);
            renderTeams();
            renderStatus();
            save();
          }
        }
      });
      editor.addEventListener("change", function(e){
        var t = e.target;
        if (t.getAttribute("data-f") === "score"){
          var team = byId(t.getAttribute("data-team"));
          if (team) t.value = team.score;
        }
      });
      editor.addEventListener("click", function(e){
        var btn = e.target.closest ? e.target.closest("[data-adj]") : null;
        if (!btn) return;
        var team = byId(btn.getAttribute("data-team"));
        if (!team) return;
        team.score += parseInt(btn.getAttribute("data-adj"), 10) || 0;
        renderTeams();
        renderStatus();
        syncScoreInputs();
        save();
      });
    }

    // 倒计时秒数
    [].slice.call(document.querySelectorAll("#secSeg [data-sec]")).forEach(function(b){
      b.addEventListener("click", function(){
        var sec = parseInt(b.getAttribute("data-sec"), 10);
        if (SEC_OPTIONS.indexOf(sec) === -1) return;
        state.settings.seconds = sec;
        [].slice.call(document.querySelectorAll("#secSeg [data-sec]")).forEach(function(x){
          x.setAttribute("aria-pressed", x === b ? "true" : "false");
        });
        if (state.phase !== "open"){
          state.remaining = sec * 1000;
          paintClock();
        }
        save();
      });
    });

    // 分值设置
    ["rightIn", "wrongIn", "penaltyIn"].forEach(function(id){
      var inp = $(id);
      if (!inp) return;
      inp.addEventListener("input", function(){
        var key = id === "rightIn" ? "right" : (id === "wrongIn" ? "wrong" : "penalty");
        state.settings[key] = clampInt(inp.value, 0, 100, state.settings[key]);
        renderButtons();
        save();
      });
      inp.addEventListener("change", function(){ inp.value = state.settings[id === "rightIn" ? "right" : (id === "wrongIn" ? "wrong" : "penalty")]; });
    });

    // 题干
    var q = $("qInput");
    if (q) q.addEventListener("input", function(){
      state.question = q.value.slice(0, 60);
      renderRound();
      save();
    });

    window.addEventListener("beforeprint", fillPrint);
    document.addEventListener("visibilitychange", function(){ if (document.hidden) flushSave(); });
    window.addEventListener("pagehide", flushSave);
    var printBtn = document.querySelector("[data-print]");
    if (printBtn) printBtn.addEventListener("click", fillPrint);

    document.addEventListener("keydown", function(e){
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var tag = e.target && e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      var k = e.key;
      if (k >= "1" && k <= "6" && k.length === 1){
        e.preventDefault();
        buzz("t" + k);
        return;
      }
      if (k === " " || k === "Spacebar"){
        e.preventDefault();
        if (state.phase !== "open") startTimer();
        return;
      }
      var low = String(k).toLowerCase();
      if (low === "j"){ e.preventDefault(); judge("right"); return; }
      if (low === "k"){ e.preventDefault(); judge("wrong"); return; }
      if (low === "n"){ e.preventDefault(); nextRound(); }
    });
  }

  /* ---------- 启动 ---------- */
  function applySaved(saved){
    if (saved && typeof saved === "object"){
      var n = normalize(saved);
      state.teams = n.teams;
      state.settings = n.settings;
      state.round = n.round;
      state.question = n.question;
    }
  }

  function fillForm(){
    var q = $("qInput");
    if (q) q.value = state.question;
    [].slice.call(document.querySelectorAll("#secSeg [data-sec]")).forEach(function(b){
      b.setAttribute("aria-pressed", parseInt(b.getAttribute("data-sec"), 10) === state.settings.seconds ? "true" : "false");
    });
    var r = $("rightIn"), w = $("wrongIn"), p = $("penaltyIn");
    if (r) r.value = state.settings.right;
    if (w) w.value = state.settings.wrong;
    if (p) p.value = state.settings.penalty;
  }

  function init(){
    bindStatus();
    bindUI();

    BuzzerStore.get(STORE_KEY).then(applySaved).then(function(){
      return BuzzerStore.list(COLLECTION);
    }).then(function(items){
      state.history = (items || []).map(function(it){
        return {
          id: it.id, round: clampInt(it.round, 1, 999, 1), question: String(it.question || ""),
          teamId: it.teamId || "", teamName: it.teamName || "—",
          ms: Number(it.ms) || 0, result: String(it.result || ""), delta: Number(it.delta) || 0,
          kind: it.kind || "score", at: Number(it.at) || 0
        };
      });
    }).catch(function(){
      state.history = [];
    }).then(function(){
      state.remaining = state.settings.seconds * 1000;
      fillForm();
      renderEditor();
      renderAll();
      if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0){
        addEventListener("load", function(){
          navigator.serviceWorker.register("sw.js").catch(function(){});
        });
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
