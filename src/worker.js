/**
 * NFD-Topic：基于 LloydAsp/nfd 改写的双向 Telegram 私聊机器人
 * - 话题模式：每个用户在管理群中有独立 Topic，直接在 Topic 里发消息即回复
 * - 人机验证：首次私聊需答对算术题（按钮），防广告机器人
 * - D1 存储：无 KV 每日写入限制；首次请求自动建表
 * - 管理命令（在用户 Topic 内发送）：/block /unblock /info /reset
 * - 支持文本/图片/文件/贴纸/语音等全部消息类型（copyMessage）
 * - 话题被删除后自动重建
 *
 * 环境变量：
 *   BOT_TOKEN   (Secret)  @BotFather 获取
 *   BOT_SECRET  (Secret)  A-Z a-z 0-9 _ -，16位以上
 *   ADMIN_UID   (Text)    你的数字 UID
 *   GROUP_ID    (Text)    开启话题的超级群 ID（-100 开头）
 *   WELCOME_MSG (Text,可选) /start 欢迎语
 *   FRAUD_DB_URL(Text,可选) 骗子 UID 列表（每行一个）
 * D1 绑定：变量名 DB
 */

const WEBHOOK = '/endpoint'
const VERIFY_TTL = 5 * 60 * 1000 // 验证题有效期
let schemaReady = false

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === WEBHOOK) return handleWebhook(request, env, ctx)
    // 管理路由需带 ?secret=BOT_SECRET，防止他人乱调用
    if (url.searchParams.get('secret') !== env.BOT_SECRET) {
      return new Response('Hello', { status: 200 })
    }
    if (url.pathname === '/registerWebhook') {
      const r = await tg(env, 'setWebhook', {
        url: `${url.protocol}//${url.hostname}${WEBHOOK}`,
        secret_token: env.BOT_SECRET,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
      })
      return json(r)
    }
    if (url.pathname === '/unRegisterWebhook') return json(await tg(env, 'deleteWebhook', {}))
    if (url.pathname === '/webhookInfo') return json(await tg(env, 'getWebhookInfo', {}))
    return new Response('Not found', { status: 404 })
  },
}

/* ---------------- Telegram & 工具 ---------------- */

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
      thread_id INTEGER,
      name      TEXT,
      username  TEXT,
      verified  INTEGER DEFAULT 0,
      blocked   INTEGER DEFAULT 0,
      answer    INTEGER,
      answer_at INTEGER,
      created   INTEGER
    )`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_thread ON users(thread_id)`),
  ])
  schemaReady = true
}

async function getUser(env, uid) {
  return env.DB.prepare('SELECT * FROM users WHERE user_id=?').bind(String(uid)).first()
}

/* ---------------- Webhook 入口 ---------------- */

async function handleWebhook(request, env, ctx) {
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.BOT_SECRET) {
    return new Response('Unauthorized', { status: 403 })
  }
  const update = await request.json()
  ctx.waitUntil(
    (async () => {
      try {
        await ensureSchema(env)
        if (update.callback_query) await onCallback(update.callback_query, env)
        else if (update.message) await onMessage(update.message, env)
      } catch (e) {
        console.log('error', e.stack || e)
      }
    })()
  )
  return new Response('Ok')
}

async function onMessage(msg, env) {
  const chatId = String(msg.chat.id)
  if (chatId === String(env.GROUP_ID)) return onGroupMessage(msg, env)
  if (msg.chat.type === 'private') return onPrivateMessage(msg, env)
}

/* ---------------- 访客私聊 ---------------- */

async function onPrivateMessage(msg, env) {
  const uid = String(msg.from.id)
  if (uid === String(env.ADMIN_UID) && msg.text === '/start') {
    return send(env, uid, '✅ Bot 运行中。请到管理群对应话题中回复用户。')
  }

  let user = await getUser(env, uid)
  const name = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ')
  if (!user) {
    await env.DB.prepare('INSERT INTO users (user_id,name,username,created) VALUES (?,?,?,?)')
      .bind(uid, name, msg.from.username || '', Date.now()).run()
    user = await getUser(env, uid)
  }
  if (user.blocked) return // 静默丢弃

  if (msg.text === '/start') {
    await send(env, uid, env.WELCOME_MSG || '你好！直接发送消息即可联系我，我会尽快回复。')
    if (user.verified) return
  }

  if (!user.verified) return sendChallenge(env, uid)

  await forwardToTopic(env, user, msg, name)
}

async function sendChallenge(env, uid) {
  const a = 1 + Math.floor(Math.random() * 9)
  const b = 1 + Math.floor(Math.random() * 9)
  const ans = a + b
  const opts = new Set([ans])
  while (opts.size < 4) opts.add(2 + Math.floor(Math.random() * 17))
  const buttons = [...opts].sort(() => Math.random() - 0.5)
    .map((n) => ({ text: String(n), callback_data: `v:${n}` }))
  await env.DB.prepare('UPDATE users SET answer=?, answer_at=? WHERE user_id=?')
    .bind(ans, Date.now(), uid).run()
  return send(env, uid, `🤖 人机验证：${a} + ${b} = ?\n请在 5 分钟内点击正确答案，通过后再发送消息。`, {
    reply_markup: { inline_keyboard: [buttons] },
  })
}

async function onCallback(cq, env) {
  const uid = String(cq.from.id)
  if (!cq.data?.startsWith('v:')) return
  const user = await getUser(env, uid)
  const pick = Number(cq.data.slice(2))
  const ok = user && !user.verified && user.answer === pick && Date.now() - user.answer_at < VERIFY_TTL

  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: ok ? '验证通过' : '答案错误或已过期' })
  await tg(env, 'deleteMessage', { chat_id: uid, message_id: cq.message.message_id })
  if (ok) {
    await env.DB.prepare('UPDATE users SET verified=1, answer=NULL WHERE user_id=?').bind(uid).run()
    return send(env, uid, '✅ 验证通过，现在可以发送消息了。')
  }
  if (user && !user.verified) return sendChallenge(env, uid)
}

async function forwardToTopic(env, user, msg, name) {
  let threadId = user.thread_id || (await createTopic(env, user, name))
  let r = await tg(env, 'copyMessage', {
    chat_id: env.GROUP_ID, message_thread_id: threadId,
    from_chat_id: msg.chat.id, message_id: msg.message_id,
  })
  // 话题被删除/关闭 → 重建后重发
  if (!r.ok && /thread|topic/i.test(r.description || '')) {
    threadId = await createTopic(env, user, name)
    r = await tg(env, 'copyMessage', {
      chat_id: env.GROUP_ID, message_thread_id: threadId,
      from_chat_id: msg.chat.id, message_id: msg.message_id,
    })
  }
  if (!r.ok) await send(env, msg.chat.id, '⚠️ 消息发送失败，请稍后再试。')
}

async function createTopic(env, user, name) {
  const title = `${name || 'User'} | ${user.user_id}`.slice(0, 128)
  const r = await tg(env, 'createForumTopic', { chat_id: env.GROUP_ID, name: title })
  if (!r.ok) throw new Error('createForumTopic failed: ' + r.description)
  const threadId = r.result.message_thread_id
  await env.DB.prepare('UPDATE users SET thread_id=? WHERE user_id=?').bind(threadId, user.user_id).run()

  const fraud = await isFraud(env, user.user_id)
  const uname = user.username ? `@${esc(user.username)}` : '无'
  await send(env, env.GROUP_ID,
    `👤 <b>新会话</b>\n名称：<a href="tg://user?id=${user.user_id}">${esc(name)}</a>\n用户名：${uname}\nUID：<code>${user.user_id}</code>` +
    (fraud ? '\n\n🚨 <b>该 UID 在骗子名单中！</b>' : '') +
    '\n\n在本话题直接发消息即可回复。命令：/block /unblock /info /reset',
    { parse_mode: 'HTML', message_thread_id: threadId })
  return threadId
}

/* ---------------- 管理群（话题内回复） ---------------- */

async function onGroupMessage(msg, env) {
  if (msg.from?.is_bot) return
  const threadId = msg.message_thread_id
  if (!threadId || !msg.is_topic_message) return // General 话题不处理
  if (msg.forum_topic_created || msg.forum_topic_edited || msg.forum_topic_closed || msg.forum_topic_reopened) return

  const user = await env.DB.prepare('SELECT * FROM users WHERE thread_id=?').bind(threadId).first()
  if (!user) return
  const reply = (text) => send(env, env.GROUP_ID, text, { message_thread_id: threadId, parse_mode: 'HTML' })
  const cmd = (msg.text || '').split(/[\s@]/)[0]

  switch (cmd) {
    case '/block':
      await env.DB.prepare('UPDATE users SET blocked=1 WHERE user_id=?').bind(user.user_id).run()
      return reply(`🚫 已屏蔽 <code>${user.user_id}</code>`)
    case '/unblock':
      await env.DB.prepare('UPDATE users SET blocked=0 WHERE user_id=?').bind(user.user_id).run()
      return reply(`✅ 已解除屏蔽 <code>${user.user_id}</code>`)
    case '/info':
      return reply(
        `UID：<code>${user.user_id}</code>\n名称：${esc(user.name)}\n用户名：${user.username ? '@' + esc(user.username) : '无'}\n` +
        `验证：${user.verified ? '是' : '否'}\n屏蔽：${user.blocked ? '是' : '否'}\n首次：${new Date(user.created).toISOString()}`)
    case '/reset':
      await env.DB.prepare('UPDATE users SET verified=0 WHERE user_id=?').bind(user.user_id).run()
      return reply('🔄 已重置验证状态，用户下次发消息需重新验证')
  }

  if (user.blocked) return reply('⚠️ 该用户已被屏蔽，消息未发送（/unblock 解除）')
  const r = await tg(env, 'copyMessage', { chat_id: user.user_id, from_chat_id: msg.chat.id, message_id: msg.message_id })
  if (!r.ok) return reply(`❌ 发送失败：${esc(r.description)}`)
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
    return fraudCache.has(String(uid))
  } catch {
    return false
  }
}
