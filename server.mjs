/* 本地 / 局域网服务端 · 现场抢答计分屏
 *
 * 零依赖，Node 18+：
 *   node server.mjs            # 默认 8788 端口
 *   node server.mjs 9000       # 指定端口
 *
 * 做两件事：
 *   1. 把当前目录当静态站点发出去（手机 / 平板扫同一内网地址即可打开）
 *   2. 提供 BuzzerStore 的 remote 接口，多台设备读写同一份数据
 *
 * 数据落在 .data/buzzer.json，进程重启不丢；删除该文件即彻底清空。
 * 接口约定与 assets/store-buzzer.js 末尾的注释一致。
 */
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const TOOL = "buzzer";
const ROOT = resolve(".");
const DATA_DIR = join(ROOT, ".data");
const DATA_FILE = join(DATA_DIR, TOOL + ".json");
const PORT = Number(process.argv[2] || process.env.PORT || 8788);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8"
};

/* ---------- 存储 ---------- */
let db = { sessions: {} };
let writeChain = Promise.resolve();

async function load(){
  try {
    db = JSON.parse(await readFile(DATA_FILE, "utf8"));
    if (!db || typeof db !== "object") db = { sessions: {} };
    if (!db.sessions) db.sessions = {};
  } catch (e){
    db = { sessions: {} };
  }
}

function persist(){
  const snapshot = JSON.stringify(db, null, 2);
  writeChain = writeChain.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(DATA_FILE, snapshot);
  }).catch((e) => console.error("写盘失败：", e.message));
  return writeChain;
}

function bucket(session){
  const sid = String(session || "").slice(0, 40) || "default";
  if (!db.sessions[sid]) db.sessions[sid] = { state: {}, collections: {} };
  const b = db.sessions[sid];
  if (!b.state) b.state = {};
  if (!b.collections) b.collections = {};
  return b;
}

/* ---------- 工具 ---------- */
function send(res, code, body, type){
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": type || "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store"
  });
  res.end(payload);
}

function readBody(req){
  return new Promise((ok, bad) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 2e6){ bad(new Error("body too large")); req.destroy(); }
    });
    req.on("end", () => {
      if (!raw) return ok({});
      try { ok(JSON.parse(raw)); } catch (e){ bad(e); }
    });
    req.on("error", bad);
  });
}

/* ---------- 接口 ---------- */
async function handleApi(req, res, url){
  const parts = url.pathname.split("/").filter(Boolean); // api, TOOL, ...
  if (parts[1] !== TOOL) return send(res, 404, { error: "unknown tool" });

  const kind = parts[2] || "";
  const id = parts[3] ? decodeURIComponent(parts[3]) : "";
  const session = url.searchParams.get("session") || "";
  const collection = url.searchParams.get("collection") || "";
  const b = bucket(session);

  if (kind === "state"){
    if (req.method === "GET") return send(res, 200, { state: b.state, session: session || "default" });
    if (req.method === "PUT"){
      const body = await readBody(req);
      if (!body || typeof body.key !== "string") return send(res, 400, { error: "key required" });
      const target = bucket(body.session || session);
      target.state[body.key] = body.value;
      await persist();
      return send(res, 200, { ok: true, state: target.state });
    }
    if (req.method === "DELETE"){
      b.state = {};
      await persist();
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: "method not allowed" });
  }

  if (kind === "items"){
    if (req.method === "GET"){
      if (!collection) return send(res, 400, { error: "collection required" });
      return send(res, 200, { items: b.collections[collection] || [] });
    }
    if (req.method === "POST"){
      const body = await readBody(req);
      const c = String(body.collection || collection || "");
      if (!c) return send(res, 400, { error: "collection required" });
      const target = bucket(body.session || session);
      const item = Object.assign({}, body.item || {});
      if (!item.id) item.id = randomUUID();
      item.createdAt = item.createdAt || new Date().toISOString();
      if (!target.collections[c]) target.collections[c] = [];
      target.collections[c].push(item);
      await persist();
      return send(res, 200, { item });
    }
    if (req.method === "DELETE"){
      if (id){
        const list = b.collections[collection] || [];
        const next = list.filter((x) => String(x.id) !== String(id));
        b.collections[collection] = next;
        await persist();
        return send(res, 200, { ok: true, removed: next.length !== list.length });
      }
      b.collections = {};
      await persist();
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: "method not allowed" });
  }

  return send(res, 404, { error: "not found" });
}

/* ---------- 静态 ---------- */
async function handleStatic(req, res, url){
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = join(ROOT, normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!file.startsWith(ROOT)) return send(res, 403, "forbidden", "text/plain; charset=utf-8");
  try {
    const buf = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    res.end(buf);
  } catch (e){
    send(res, 404, "404 Not Found", "text/plain; charset=utf-8");
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
  if (req.method === "OPTIONS") return send(res, 204, "");
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method not allowed" });
    return await handleStatic(req, res, url);
  } catch (e){
    send(res, 500, { error: e.message });
  }
});

await load();
server.listen(PORT, () => {
  console.log("现场抢答计分屏 · 服务已启动");
  console.log("  本机      http://localhost:" + PORT + "/");
  console.log("  局域网    http://<本机 IP>:" + PORT + "/");
  console.log("  数据文件  .data/" + TOOL + ".json");
  console.log("  接服务端  页面地址后加 ?store=remote&api=http://<本机 IP>:" + PORT + "/api");
});