-- 可选：Worker 首次运行会自动建表，此文件用于手动初始化
CREATE TABLE IF NOT EXISTS users (
  user_id   TEXT PRIMARY KEY,
  thread_id INTEGER,
  name      TEXT,
  username  TEXT,
  verified  INTEGER DEFAULT 0,
  blocked   INTEGER DEFAULT 0,
  answer    INTEGER,
  answer_at INTEGER,
  created   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_thread ON users(thread_id);
