/**
 * NFD-Private：双向 Telegram 私聊机器人（Cloudflare Workers + D1）
 * 基于 LloydAsp/nfd 改写，不需要群组、不需要话题
 *
 * 工作方式：
 * - 访客私聊 bot → 消息转发给你（管理员）
 * - 你"回复（Reply）"那条消息 → bot 把内容发回给访客
 * - 访客首次私聊需通过人机验证（点按钮答算术题）
 * - 支持文字、图片、文件、贴纸、语音等全部消息类型
 *
 * 管理命令（回复访客消息时发送）：
 *   /block    屏蔽该用户
 *   /unblock  解除屏蔽
 *   /info     查看用户信息
 *   /reset    重置该用户验证状态
 *
 * 环境变量：
 *   BOT_TOKEN    (Secret) @BotFather 获取
 *   BOT_SECRET   (Secret) A-Z a-z 0-9 _ -，16 位以上
 *   ADMIN_UID    (Text)   你的数字 UID
 *   WELCOME_MSG  (Text，可选) /start 欢迎语
 *   FRAUD_DB_URL (Text，可选) 骗子 UID 列表，每行一个
 * D1 绑定：变量名 DB
 */

const WEBHOOK = '/endpoint'
const VERIFY_TTL = 5 * 60 * 1000 // 验证题有效期 5 分钟
const CARD_INTERVAL = 30 * 60 * 1000 // 同一用户资料卡最短间隔 30 分钟
let schemaReady = false

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === WEBHOOK) return handleWebhook(request, env, ctx)
    // 管理路由需带 ?secret=BOT_SECRET
    if (url.searchParams.get('secret') !== env.BOT_SECRET) {
      return new Response('Hello', { status: 200 })
    }
    if (url.pathname === '/registerWebhook') {
      return json(await tg(env, 'setWebhook', {
        url: `${url.protocol}//${url.hostname}${WEBHOOK}`,
        secret_token: env.BOT_SECRET,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
      }))
    }
    if (url.pathname === '/unRegisterWebhook') return json(await tg(env, 'deleteWebhook', {}))
    if (url.pathname === '/webhookInfo') return json(await tg(env, 'getWebhookInfo', {}))
    return new Response('Not found', { status: 404 })
  },
}

/* ---------------- Telegram 与工具 ---------------- */

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({ ok: false, description: 'bad json' }))
  if (!data.ok) console.log(method, JSON.stringify(data))
  return data
}

const json = (o) => new Response(JSON.stringify(o, null, 2), { headers: { 'content-type': 'application/json' } })
const send = (env, chat_id, text, extra = {}) => tg(env, 'sendMessage', { chat_id, text, ...extra })
const esc = (s = '') => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

async function ensureSchema(env) {
  if (schemaReady) return
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
      user_id   TEXT PRIMARY KEY,
      name      TEXT,
      username  TEXT,
      verified  INTEGER DEFAULT 0,
      blocked   INTEGER DEFAULT 0,
      answer    INTEGER,
      answer_at INTEGER,
      last_card INTEGER DEFAULT 0,
      created   INTEGER
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS msg_map (
      admin_msg_id INTEGER PRIMARY KEY,
      user_id      TEXT,
      created      INTEGER
    )`),
  ])
  schemaReady = true
}

const getUser = (env, uid) => env.DB.prepare('SELECT * FROM users WHERE user_id=?').bind(String(uid)).first()
const mapMsg = (env, mid, uid) =>
  env.DB.prepare('INSERT OR REPLACE INTO msg_map (admin_msg_id,user_id,created) VALUES (?,?,?)')
    .bind(mid, String(uid), Date.now()).run()

/* ---------------- Webhook 入口 ---------------- */

async function handleWebhook(request, env, ctx) {
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.BOT_SECRET) {
    return new Response('Unauthorized', { status: 403 })
  }
  const update = await request.json()
  ctx.waitUntil((async () => {
    try {
      await ensureSchema(env)
      if (update.callback_query) await onCallback(update.callback_query, env)
      else if (update.message?.chat?.type === 'private') await onMessage(update.message, env)
      // 群组消息一律忽略
    } catch (e) {
      console.log('error', e.stack || e)
    }
  })())
  return new Response('Ok')
}

async function onMessage(msg, env) {
  if (String(msg.chat.id) === String(env.ADMIN_UID)) return onAdminMessage(msg, env)
  return onGuestMessage(msg, env)
}

/* ---------------- 管理员 ---------------- */

async function onAdminMessage(msg, env) {
  const admin = env.ADMIN_UID
  const reply = msg.reply_to_message
  if (!reply) {
    return send(env, admin,
      'ℹ️ 用法：<b>回复</b>转发来的消息即可回复该用户。\n' +
      '命令（同样以回复方式发送）：/block /unblock /info /reset', { parse_mode: 'HTML' })
  }

  const row = await env.DB.prepare('SELECT user_id FROM msg_map WHERE admin_msg_id=?').bind(reply.message_id).first()
  if (!row) return send(env, admin, '⚠️ 找不到这条消息对应的用户（可能是部署前的旧消息）')
  const uid = row.user_id
  const cmd = (msg.text || '').split(/[\s@]/)[0]

  switch (cmd) {
    case '/block':
      await env.DB.prepare('UPDATE users SET blocked=1 WHERE user_id=?').bind(uid).run()
      return send(env, admin, `🚫 已屏蔽 ${uid}`)
    case '/unblock':
      await env.DB.prepare('UPDATE users SET blocked=0 WHERE user_id=?').bind(uid).run()
      return send(env, admin, `✅ 已解除屏蔽 ${uid}`)
    case '/reset':
      await env.DB.prepare('UPDATE users SET verified=0 WHERE user_id=?').bind(uid).run()
      return send(env, admin, `🔄 已重置 ${uid} 的验证状态`)
    case '/info': {
      const u = await getUser(env, uid)
      if (!u) return send(env, admin, '找不到该用户')
      return send(env, admin,
        `UID：<code>${u.user_id}</code>\n名称： <a href="tg://user?id=${u.user_id}">${esc(u.name)}</a>\n` +
        `用户名：${u.username ? '@' + esc(u.username) : '无'}\n已验证：${u.verified ? '是' : '否'}\n` +
        `已屏蔽：${u.blocked ? '是' : '否'}`, { parse_mode: 'HTML' })
    }
  }

  const r = await tg(env, 'copyMessage', { chat_id: uid, from_chat_id: admin, message_id: msg.message_id })
  if (!r.ok) return send(env, admin, `❌ 发送失败：${r.description}`)
}

/* ---------------- 访客 ---------------- */

async function onGuestMessage(msg, env) {
  const uid = String(msg.from.id)
  const name = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ')
  let user = await getUser(env, uid)
  if (!user) {
    await env.DB.prepare('INSERT INTO users (user_id,name,username,created) VALUES (?,?,?,?)')
      .bind(uid, name, msg.from.username || '', Date.now()).run()
    user = await getUser(env, uid)
  } else {
    await env.DB.prepare('UPDATE users SET name=?, username=? WHERE user_id=?')
      .bind(name, msg.from.username || '', uid).run()
  }
  if (user.blocked) return // 静默丢弃

  if (msg.text === '/start') {
    await send(env, uid, env.WELCOME_MSG || '你好！直接发送消息即可联系我，我会尽快回复。')
    if (user.verified) return
  }
  if (!user.verified) return sendChallenge(env, uid)

  // 资料卡：首次或间隔 30 分钟以上才发，避免刷屏；用户隐藏转发来源时也能回复资料卡
  if (Date.now() - (user.last_card || 0) > CARD_INTERVAL) {
  await env.DB.prepare('UPDATE users SET last_card=? WHERE user_id=?').bind(Date.now(), uid).run()
  const header = await send(env, env.ADMIN_UID,
    `👤 <a href="tg://user?id=${uid}">${esc(name)}</a> ${msg.from.username ? '@' + esc(msg.from.username) : ''} · <code>${uid}</code>` +
    ((await isFraud(env, uid)) ? '\n🚨 <b>该 UID 在骗子名单中！</b>' : ''),
    { parse_mode: 'HTML', disable_notification: true })
  if (header.ok) await mapMsg(env, header.result.message_id, uid)
  }

  const r = await tg(env, 'forwardMessage', { chat_id: env.ADMIN_UID, from_chat_id: uid, message_id: msg.message_id })
  if (r.ok) await mapMsg(env, r.result.message_id, uid)
  else await send(env, uid, '⚠️ 消息发送失败，请稍后再试。')
}

async function sendChallenge(env, uid) {
  const a = 1 + Math.floor(Math.random() * 9)
  const b = 1 + Math.floor(Math.random() * 9)
  const ans = a + b
  const opts = new Set([ans])
  while (opts.size < 4) opts.add(2 + Math.floor(Math.random() * 17))
  const buttons = [...opts].sort(() => Math.random() - 0.5).map((n) => ({ text: String(n), callback_data: `v:${n}` }))
  await env.DB.prepare('UPDATE users SET answer=?, answer_at=? WHERE user_id=?').bind(ans, Date.now(), uid).run()
  return send(env, uid, `🤖 人机验证：${a} + ${b} = ?\n请在 5 分钟内点击正确答案，通过后再发送消息。`, {
    reply_markup: { inline_keyboard: [buttons] },
  })
}

async function onCallback(cq, env) {
  if (!cq.data?.startsWith('v:')) return
  const uid = String(cq.from.id)
  const user = await getUser(env, uid)
  const ok = user && !user.verified && user.answer === Number(cq.data.slice(2)) && Date.now() - user.answer_at < VERIFY_TTL

  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: ok ? '验证通过' : '答案错误或已过期' })
  await tg(env, 'deleteMessage', { chat_id: uid, message_id: cq.message.message_id })
  if (ok) {
    await env.DB.prepare('UPDATE users SET verified=1, answer=NULL WHERE user_id=?').bind(uid).run()
    return send(env, uid, '✅ 验证通过，请重新发送你的消息。')
  }
  if (user && !user.verified) return sendChallenge(env, uid)
}

/* ---------------- 骗子库（可选） ---------------- */

let fraudCache = null
async function isFraud(env, uid) {
  if (!env.FRAUD_DB_URL) return false
  try {
    if (!fraudCache) {
      const t = await fetch(env.FRAUD_DB_URL).then((r) => r.text())
      fraudCache = new Set(t.split('\n').map((s) => s.trim()).filter(Boolean))
    }
    return fraudCache.has(uid)
  } catch {
    return false
  }
}
