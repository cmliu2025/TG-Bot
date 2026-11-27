# NFD-Topic 双向 Telegram 私聊机器人（Cloudflare Workers + D1）

基于 [LloydAsp/nfd](https://github.com/LloydAsp/nfd) 改写。

## 功能
- 话题模式：每个用户在管理群里一个 Topic，直接在 Topic 中发消息即回复
- 人机验证：首次私聊需点按钮答算术题
- D1 存储，首次请求自动建表
- 支持文字、图片、文件、贴纸、语音等全部消息类型
- Topic 被删除后会自动重建
- 可选骗子库提醒
- Topic 内命令：`/block` `/unblock` `/info` `/reset`

## 目录
```
nfd-topic/
├── src/worker.js        # 主程序
├── wrangler.toml        # Wrangler 配置
├── schema.sql           # 建表 SQL（可选）
├── package.json
├── .dev.vars.example    # 本地开发用的机密示例
└── README.md
```

## 准备
1. 找 @BotFather 创建 bot，拿到 `BOT_TOKEN`
2. 找 @userinfobot 查你的 UID，填到 `ADMIN_UID`
3. 新建群 → 开启「话题」→ 把 bot 设为管理员（要有「管理话题」权限），查到群 ID（`-100` 开头），填到 `GROUP_ID`
4. 生成一个随机字符串作为 `BOT_SECRET`（只能用 A-Z a-z 0-9 _ -）

## 部署方式 A：控制台
1. D1 → Create，名称填 `nfd`
2. Workers → Create → 粘贴 `src/worker.js` → Deploy
3. Settings → Bindings → D1，**变量名填 `DB`**
4. Settings → Variables：`BOT_TOKEN`、`BOT_SECRET` 设为 Secret；`ADMIN_UID`、`GROUP_ID` 设为 Text
5. 浏览器访问 `https://<worker>.workers.dev/registerWebhook?secret=<BOT_SECRET>`

## 部署方式 B：Wrangler
```bash
npm install
npx wrangler login
npx wrangler d1 create nfd          # 把输出的 database_id 填进 wrangler.toml
# 修改 wrangler.toml 里的 ADMIN_UID / GROUP_ID
npx wrangler secret put BOT_TOKEN
npx wrangler secret put BOT_SECRET
npm run deploy
```
然后访问 `/registerWebhook?secret=<BOT_SECRET>`。

## 管理接口（都要带 `?secret=`）
| 路径 | 作用 |
|---|---|
| `/registerWebhook` | 注册 Webhook |
| `/unRegisterWebhook` | 删除 Webhook |
| `/webhookInfo` | 查看状态和最近一次错误 |

## 测试清单
- [ ] 用小号私聊 bot，发 `/start`，能收到欢迎语和验证题
- [ ] 点错答案会换一道题，点对后提示验证通过
- [ ] 小号发消息后，群里自动新建 Topic，有资料卡和消息
- [ ] 在 Topic 中发文字/图片，小号能收到
- [ ] `/block` 后小号的消息不再出现，`/unblock` 后恢复
- [ ] 删掉 Topic，小号再发消息时会自动重建

## 排查
- 先看 `/webhookInfo?secret=...` 里的 `last_error_message`
- 看实时日志：`npm run logs`
- 无法创建 Topic：检查 bot 是否是管理员、有没有「管理话题」权限、群有没有开话题
- 群里消息没反应：检查 `GROUP_ID` 是否正确（带 `-100`）；bot 设为管理员后才能收到群消息
