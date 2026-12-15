import { DatabaseSync } from "node:sqlite";
import {
  openSync,
  closeSync,
  realpathSync,
  lstatSync,
  chmodSync,
} from "node:fs";
import { resolve, isAbsolute } from "node:path";

function privateFile(path) {
  if (!isAbsolute(path || "") || realpathSync(path) !== resolve(path))
    throw new Error("Mail budget must be an existing canonical private file");
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 1048576 ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
  )
    throw new Error("Mail budget file is not private");
}
export function initializeMailBudget(path, { daily, total }, now = Date.now()) {
  if (
    !isAbsolute(path || "") ||
    ![daily, total].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 1000000,
    ) ||
    daily > total
  )
    throw new Error(
      "Explicit positive daily and total mail limits are required",
    );
  const fd = openSync(path, "wx", 0o600);
  closeSync(fd);
  if (process.platform !== "win32") chmodSync(path, 0o600);
  privateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA journal_mode=DELETE; CREATE TABLE budget(id INTEGER PRIMARY KEY CHECK(id=1),daily_limit INTEGER NOT NULL,total_limit INTEGER NOT NULL,day TEXT NOT NULL,day_used INTEGER NOT NULL,total_used INTEGER NOT NULL,approved_at INTEGER NOT NULL);",
    );
    db.prepare("INSERT INTO budget VALUES(1,?,?,?,?,?,?)").run(
      daily,
      total,
      dayKey(now),
      0,
      0,
      now,
    );
  } finally {
    db.close();
  }
}
function dayKey(now) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
export function reserveMailBudget(path, now = Date.now()) {
  privateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    const row = db.prepare("SELECT * FROM budget WHERE id=1").get(),
      day = dayKey(now);
    if (
      !row ||
      !Number.isSafeInteger(row.daily_limit) ||
      !Number.isSafeInteger(row.total_limit) ||
      row.daily_limit < 1 ||
      row.total_limit < 1 ||
      row.day_used < 0 ||
      row.total_used < 0
    )
      throw new Error("Mail budget requires administrator review");
    const daily = row.day === day ? row.day_used : 0;
    if (daily >= row.daily_limit || row.total_used >= row.total_limit)
      throw new Error("Email sending is paused at the approved free allowance");
    db.prepare(
      "UPDATE budget SET day=?,day_used=?,total_used=? WHERE id=1",
    ).run(day, daily + 1, row.total_used + 1);
    db.exec("COMMIT");
    return {
      remainingToday: row.daily_limit - daily - 1,
      remainingTotal: row.total_limit - row.total_used - 1,
    };
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw e;
  } finally {
    db.close();
  }
}
