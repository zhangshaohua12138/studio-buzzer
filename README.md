# 现场抢答（studio-buzzer）

独立项目：Vue 3 + Element Plus 管理端 + 手机抢答页 + 大屏展示页 + Node 零依赖后端。
计划线上：https://studio.jevious.top/buzzer/ （官网只放入口链接；本文为部署说明，尚未部署）

## 功能

- **抢答房间**：多个活动房间，标题、队伍/个人模式、答对加分/答错扣分、开放/停止加入
- **选手加入**：二维码扫码或 6 位房间码手动输入，填队名/名字加入（重名拦截，刷新不丢身份）
- **主持人控制台**：填题目、倒计时 3/5/10 秒、抢答窗口 10/20/30/60 秒、开始抢答、锁定、下一轮、清空本轮
  - 实时抢答顺序与用时（**以服务端收到请求的时刻判定先后**，不信手机时钟）
  - 倒计时期间抢跑拦截并记录；第一名默认最快者，可改判；判对/判错计分，可撤销/改判
- **选手手机页**：大圆形抢答按钮（倒计时橙 / 开放绿脉冲 / 已抢到显示名次用时），声音+震动提示，实时顺序与排行榜
- **大屏展示页**：免登录 token 链接，深色大字显示题目、倒计时/状态、抢到者、抢答顺序、排行榜，带扫码加入二维码与房间码，适合投屏（含全屏按钮）
- **选手与排行榜**：在线状态、手动加减分（快捷 ±1 / 自定义）、改名、移除、重置分数、清空选手
- **记录与导出**：每轮题目/顺序/用时/判定、计分记录；排行榜 CSV、抢答记录 CSV（Excel 可开）
- 二维码与大屏链接可换新作废旧的；房间码可换新

实时性：短轮询（选手 500ms、控制台/大屏 700ms），简单可靠；倒计时显示用服务端时间校准。

## 本地运行

```bash
npm install
npm run build
ACCESS_KEY=<管理密钥> PORT=8106 node server/index.js
# 打开 http://127.0.0.1:8106/ ，输入密钥进管理端
```

开发模式（前端热更新）：

```bash
ACCESS_KEY=<管理密钥> npm run dev:server   # 后端 8106
npm run dev                                # 前端 5176，/api 代理到 8106
```

自测（临时端口/数据，不影响正式数据）：

```bash
npm run build && node scripts/selftest.mjs
```

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8106` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址（只给本机反代；直连测试可设 `0.0.0.0`） |
| `ACCESS_KEY` | 无 | **管理密钥，服务端校验，必填**。未设置时随机生成并打印日志，重启即变 |
| `DATA_FILE` | `./data/db.json` | JSON 数据文件（原子写 + 5 份轮转备份 `.bak.1~5`） |
| `BASE_PATH` | 无 | 部署子路径如 `/buzzer`；反代已剥前缀可不设，设了两种都兼容 |
| `SESSION_DAYS` | `7` | 管理端登录会话有效天数 |

密钥只在服务端环境变量里，前端包与仓库中没有密钥；管理端只输密钥登录，无改密入口。

## 部署（官网服务器，待执行）

与扫码签到（8102）、值班排班（8103）同一形态：

- 程序目录：`/opt/studio-buzzer`（`server/`、`dist/`、`package.json`；后端零依赖，无需 `npm install`）
- systemd 服务：`studio-buzzer`，监听 `127.0.0.1:8106`
- 数据文件：`/var/lib/studio-buzzer/db.json`（目录需服务用户可写；原子写 + 轮转备份）
- 密钥文件：`/etc/studio-buzzer.env`（权限 600，含 `ACCESS_KEY=...`，不要写进仓库）
- nginx：`location ^~ /buzzer/` 反代到 `127.0.0.1:8106`（**必须带 `^~`**，否则静态文件正则会抢走 JS/CSS 导致白屏，签到项目踩过此坑）

systemd 单元示例 `/etc/systemd/system/studio-buzzer.service`：

```ini
[Unit]
Description=Studio Buzzer
After=network.target

[Service]
WorkingDirectory=/opt/studio-buzzer
EnvironmentFile=/etc/studio-buzzer.env
Environment=PORT=8106
Environment=HOST=127.0.0.1
Environment=DATA_FILE=/var/lib/studio-buzzer/db.json
Environment=BASE_PATH=/buzzer
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`/etc/studio-buzzer.env`（600）：

```
ACCESS_KEY=<与其它管理端一致的管理密钥>
```

nginx 片段示例：

```nginx
location ^~ /buzzer/ {
    proxy_pass http://127.0.0.1:8106/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

部署后验证：

```bash
systemctl enable --now studio-buzzer
curl -s http://127.0.0.1:8106/api/health
curl -s https://studio.jevious.top/buzzer/api/health
# 浏览器打开 https://studio.jevious.top/buzzer/ 登录，建房间扫码试抢一轮
```

官网入口卡片链接改为 `https://studio.jevious.top/buzzer/`（旧版 `apps/buzzer/` 保留或下线另行决定，部署前先备份）。

## 路由与接口速览

前端 hash 路由：`#/rooms` 房间列表、`#/room/:id/console|players|share|records` 管理端、
`#/j/:joinToken` 选手扫码、`#/join?code=XXXXXX` 输房间码、`#/screen/:screenToken` 大屏。
短链 `/j/:token`、`/screen/:token`、`/join` 由服务端 302 到对应 hash 路由。

接口：`GET /api/health`；管理端 `/api/admin/*`（Bearer 会话令牌）；
公开 `/api/public/join/:joinToken/*`（选手令牌走 `X-Player-Token` 头）、
`/api/public/join-by-code`、`/api/public/rooms/by-code/:code`、`/api/public/screen/:screenToken`。
