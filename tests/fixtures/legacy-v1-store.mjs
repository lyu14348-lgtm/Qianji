import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "files"), { recursive: true });
  const db = new DatabaseSync(join(dir, "three-body.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO schema_version VALUES(1);
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,password TEXT NOT NULL,role TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,name TEXT NOT NULL,provider TEXT NOT NULL,role TEXT NOT NULL);
    INSERT OR IGNORE INTO agents VALUES('agent-codex','Codex','codex','后端开发');
    INSERT OR IGNORE INTO agents VALUES('agent-antigravity','反重力','antigravity','前端设计');
    INSERT OR IGNORE INTO agents VALUES('agent-qoder','Qoder','qoder','开发协作');
    CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS channel_members(channel_id TEXT NOT NULL REFERENCES channels(id),member_id TEXT NOT NULL,PRIMARY KEY(channel_id,member_id));
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,channel_id TEXT NOT NULL REFERENCES channels(id),sender_id TEXT NOT NULL REFERENCES users(id),body TEXT NOT NULL,mentions TEXT NOT NULL,attachments TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(sender_id,channel_id,request_id));
    CREATE TABLE IF NOT EXISTS deliveries(message_id TEXT NOT NULL REFERENCES messages(id),member_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(message_id,member_id));
    CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),message_id TEXT NOT NULL REFERENCES messages(id),is_read INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL,UNIQUE(user_id,message_id));
    CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),uploader_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS preferences(user_id TEXT PRIMARY KEY REFERENCES users(id),value TEXT NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY,channels TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,entity_id TEXT NOT NULL,created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_channel_seq ON messages(channel_id,seq);
    CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(user_id,created);`);
  return {
    db,
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const v = fn();
        db.exec("COMMIT");
        return v;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
