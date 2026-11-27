-- 可选：Worker 首次运行会自动建表
CREATE TABLE IF NOT EXISTS users (
  user_id   TEXT PRIMARY KEY,
  name      TEXT,
  username  TEXT,
  verified  INTEGER DEFAULT 0,
  blocked   INTEGER DEFAULT 0,
  answer    INTEGER,
  answer_at INTEGER,
  last_card INTEGER DEFAULT 0,
  created   INTEGER
);
CREATE TABLE IF NOT EXISTS msg_map (
  admin_msg_id INTEGER PRIMARY KEY,
  user_id      TEXT,
  created      INTEGER
);
