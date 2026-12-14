# 现场抢答计分屏

工作室的独立小应用：一台电脑接投影当主屏，6 组队员按键盘或点屏幕抢答，主持人判分。
纯前端、零依赖、无构建步骤，数据默认存到工作室的统一后端（`studio.jevious.top/api`），多台设备共用一份比分；连不上时自动退回本机浏览器。

- 官网入口：<https://studio.jevious.top/>
- 在线使用：<https://zhangshaohua12138.github.io/studio-buzzer/>

## 功能

- **6 组队伍**：名称可改（默认一号台…六号台），分数可手填或用 −/+ 微调。
- **键盘抢答**：`1`–`6` 对应六组，先按的锁定其他人，屏幕上同时亮起该组。
- **出题倒计时**：10 / 20 / 30 秒可选，最后 5 秒数字转橙；走完没人抢记为「超时」。
- **抢跑判定**：没开始计时就按键 = 抢跑，扣分（默认 −5）并禁答本题，下一题自动解除。
- **加减分可调**：答对默认 +10、答错默认 −5、抢跑默认 −5，现场随时改。
- **轮次管理**：下一题递增题号；「撤销本题」把本题的分数与记录一起回退；记录表按题列出谁抢到、用时、判定、得分。
- **提示音**：WebAudio 现场合成，抢答 / 超时 / 判对 / 判错 / 抢跑各不相同，无外链音频文件；可一键静音。
- **导出与打印**：导出 CSV（含队伍得分 + 全部轮次记录，UTF-8 BOM，Excel 直接打开）；`打印记分表` 输出干净的纸质版。
- **快捷键**：`空格` 开始计时、`J` 判对、`K` 判错、`N` 下一题。
- **全屏**、深浅色主题、手机/平板可用、离线可用（Service Worker）。

## 使用场景

- 安全生产月、知识竞赛、业务培训的现场抢答环节。
- 没有实体抢答器时：主屏全屏投影，队员看大屏或用自己的手机按键。
- 赛后要留痕：导出 CSV 归档，或打印一份记分表签字。
- 多轮次活动：一路「下一题」走完，记录表就是完整赛况。

## 数据存储

业务代码只调 `window.BuzzerStore`，不直接读写 `localStorage`。两套实现：

| 模式 | 数据在哪 | 适用 |
| --- | --- | --- |
| `local`（默认） | 本机 `localStorage`，key 形如 `studio-buzzer-<场次>:<key>` | 单机现场、离线 |
| `remote` | `fetch` 到 `${STUDIO_API}/buzzer/...` | 多台设备共享同一场次 |

开关：

```js
window.STUDIO_STORE_MODE = "remote";        // 默认 "local"
window.STUDIO_API = "http://192.168.1.10:8788/api";
window.STUDIO_SESSION = "s20261214";        // 可选，默认按日期自动生成
```

也可以用地址参数，现场多台设备直接发同一个链接：

```
http://192.168.1.10:8788/?store=remote&api=http://192.168.1.10:8788/api&session=anquan2026
```

remote 请求失败会自动回退本地并在顶部标出「本地模式（离线）」，断网也不至于开不了场。

Store 接口（全部返回 Promise）：

```js
BuzzerStore.get(key) / set(key, value)
BuzzerStore.list(collection) / push(collection, item) / remove(collection, id)
BuzzerStore.clear()
BuzzerStore.status() / onStatus(fn) / session()
```

## 本地运行

直接用浏览器打开 `index.html` 即可（`local` 模式）。要跑 `remote` 模式或多设备共享：

```bash
node server.mjs          # 默认 8788 端口，零依赖，Node 18+
```

- 主屏：<http://localhost:8788/>
- 手机：`http://<本机 IP>:8788/?store=remote&api=http://<本机 IP>:8788/api&session=anquan2026`
- 数据文件：`.data/buzzer.json`，删掉即清空

只想起静态服务也可以：

```bash
python -m http.server 8000
```

## 部署

- GitHub Pages：`main` 分支根目录，推送即自动更新（已带 `.nojekyll`）。
- 自建：任意静态托管 + 一个实现上述 REST 约定的后端即可。

## 技术说明

- 纯前端、零依赖、无 CDN、无外部字体、无构建；样式复用工作室的 `style.css` / `tool.css`，本工具自己的样式在 `assets/tool-buzzer.css`。
- 逻辑在 `assets/tool-buzzer.js`（状态机 + 渲染），数据层在 `assets/store-buzzer.js`（适配器）。
- 视觉：暖白底 `#FAF9F5`、墨色 `#141413`、陶土橙 `#CC785C`，衬线标题 + 等宽小标签，方角细边框。
- 无障碍：号牌是原生按钮、`aria-live` 播报抢答结果、支持 `prefers-reduced-motion`。
- 隐私：不埋点、不采集个人信息；数据只存在工作室自己的服务器或本机浏览器。

## 更新日志

- **2026-12-14**：升级为完整可用的小项目。新增队伍命名与分数修正、抢跑判定与扣分、轮次撤销、WebAudio 提示音、CSV 导出、打印记分表、全屏、离线缓存与 PWA manifest；数据层改为 `BuzzerStore` 适配器（local / remote 可切、支持场次）；新增零依赖 `server.mjs`。
- 早期版本：单页演示，固定 6 组与 5 道题。
