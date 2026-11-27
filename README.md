# NFD-Private 双向 Telegram 私聊机器人（Cloudflare Workers + D1）

基于 [LloydAsp/nfd](https://github.com/LloydAsp/nfd) 改写。**纯私聊，不需要群组。**

## 功能
- 访客私聊 bot，消息转发给你；你**回复**那条消息，就会发回给访客
- 人机验证：首次私聊需点按钮答算术题，防广告机器人
- 资料卡：新用户（或 30 分钟没说过话的用户）发消息时，先发一张资料卡（名称 / 用户名 / UID）；即使对方隐藏了转发来源，回复资料卡也能联系到他
- 支持文字、图片、文件、贴纸、语音等全部消息类型
- D1 存储，首次请求自动建表
- 命令（以回复方式发送）：`/block` `/unblock` `/info` `/reset`
- 可选骗子库提醒

## 需要的变量
| 变量 | 类型 | 说明 |
|---|---|---|
| `BOT_TOKEN` | Secret | @BotFather 获取 |
| `BOT_SECRET` | Secret | 随机字符串，A-Z a-z 0-9 _ - |
| `ADMIN_UID` | Text | 你的数字 ID（@userinfobot） |
| `WELCOME_MSG` | Text，可选 | /start 欢迎语 |
| `FRAUD_DB_URL` | Text，可选 | 骗子 UID 列表 |

D1 绑定变量名：**`DB`**

## 部署方式 A：控制台
1. D1 → Create，名称 `nfd`
2. Workers → Create → 粘贴 `src/worker.js` → Deploy
3. Settings → Bindings → D1，变量名 `DB`
4. Settings → Variables 填好上表的变量
5. 浏览器访问 `https://<worker>.workers.dev/registerWebhook?secret=<BOT_SECRET>`，返回 `"ok": true` 即成功

## 部署方式 B：Wrangler
```bash
npm install
npx wrangler login
npx wrangler d1 create nfd          # 把 database_id 填进 wrangler.toml
# 修改 wrangler.toml 里的 ADMIN_UID
npx wrangler secret put BOT_TOKEN
npx wrangler secret put BOT_SECRET
npm run deploy
```

## 管理接口（都要带 `?secret=`）
| 路径 | 作用 |
|---|---|
| `/registerWebhook` | 注册 Webhook |
| `/unRegisterWebhook` | 删除 Webhook |
| `/webhookInfo` | 查看状态和最近一次错误 |

## 测试清单
- [ ] 小号私聊发 `/start`，收到欢迎语和验证题
- [ ] 点错答案会换题；点对后提示验证通过
- [ ] 小号发消息，你收到资料卡和转发的消息
- [ ] 你回复转发的消息（文字 / 图片），小号能收到
- [ ] 回复资料卡也能发给小号
- [ ] `/block` 后小号的消息不再转发，`/unblock` 后恢复

## 排查
- `/webhookInfo?secret=...` 查看 `last_error_message`
- `npm run logs` 看实时日志
- 回复后提示"找不到对应用户"：要回复 bot 转发来的消息或资料卡，不能回复其他消息
