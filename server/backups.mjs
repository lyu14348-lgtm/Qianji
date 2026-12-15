import { randomUUID, createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, lstat, realpath, rm } from "node:fs/promises";
import { join, resolve, isAbsolute, dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { backupPublicKey, createBackupArchive } from "./backup-archive.mjs";
import { createCloudBackup, normalizeCloudBackup } from "./backup-cloud.mjs";

const DAY = 86400000,
  HEX = /^[a-f0-9]{64}$/,
  ID = /^[a-f0-9-]{36}$/;
export function nextBackupTime(now) {
  const shifted = new Date(now + 8 * 3600000),
    day =
      Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate(),
        3,
      ) -
      8 * 3600000;
  return day > now ? day : day + DAY;
}
export function retainedBackupIds(jobs) {
  const keep = new Set(),
    days = new Set(),
    weeks = new Set();
  for (const job of [...jobs].sort((a, b) => b.created - a.created)) {
    if (!job.confirmed) continue;
    const date = new Date(job.created + 8 * 3600000),
      day = date.toISOString().slice(0, 10),
      week = new Date(
        Date.UTC(
          date.getUTCFullYear(),
          date.getUTCMonth(),
          date.getUTCDate() - ((date.getUTCDay() + 6) % 7),
        ),
      )
        .toISOString()
        .slice(0, 10);
    if (!days.has(day) && days.size < 7) {
      days.add(day);
      keep.add(job.id);
    }
    if (!weeks.has(week) && weeks.size < 4) {
      weeks.add(week);
      keep.add(job.id);
    }
  }
  return keep;
}
async function privateFile(path, maximum) {
  if (!isAbsolute(path || "") || resolve(path) !== (await realpath(path)))
    throw new Error("BACKUP_CONFIG_PATH_INVALID");
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > maximum ||
    (process.platform !== "win32" && (info.mode & 0o077) !== 0)
  )
    throw new Error("BACKUP_CONFIG_FILE_NOT_PRIVATE");
  return readFile(path, "utf8");
}
export async function readBackupConfiguration(env = process.env) {
  const config = {};
  if (env.TB_BACKUP_PUBLIC_KEY_FILE) {
    config.publicKey = await privateFile(env.TB_BACKUP_PUBLIC_KEY_FILE, 16384);
    backupPublicKey(config.publicKey);
  }
  if (env.TB_BACKUP_CLOUD_CONFIG)
    config.cloud = normalizeCloudBackup(
      JSON.parse(await privateFile(env.TB_BACKUP_CLOUD_CONFIG, 16384)),
    );
  if (env.TB_BACKUP_MAX_BYTES) {
    config.maxBytes = Number(env.TB_BACKUP_MAX_BYTES);
    if (
      !Number.isSafeInteger(config.maxBytes) ||
      config.maxBytes < 1024 * 1024 ||
      config.maxBytes > 8 * 1024 ** 3
    )
      throw new Error("BACKUP_MAX_BYTES_INVALID");
  }
  return config;
}
export function createBackups({
  db,
  transaction,
  dataDir,
  need,
  changed,
  config = {},
  clock = Date.now,
  archiveFactory = createBackupArchive,
  cloudFactory = createCloudBackup,
}) {
  const all = (sql, ...args) => db.prepare(sql).all(...args),
    get = (sql, ...args) => db.prepare(sql).get(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const root = resolve(dataDir, "encrypted-backups"),
    key = config.publicKey ? backupPublicKey(config.publicKey) : null,
    cloud = config.cloud ? cloudFactory(config.cloud) : null;
  let timer,
    busy,
    stopped = true,
    controller;
  const policy = () => get("SELECT * FROM backup_policy WHERE id=1");
  const cloudScope = config.cloud
    ? createHash("sha256")
        .update(
          JSON.stringify({
            endpoint: config.cloud.endpoint,
            bucket: config.cloud.bucket,
            region: config.cloud.region,
            prefix: config.cloud.prefix,
          }),
        )
        .digest("hex")
    : "";
  const cloudAuthorized = (p) =>
    !!(
      cloud &&
      p.cloud_enabled &&
      p.cloud_extra_cost_allowed &&
      p.cloud_scope === cloudScope
    );
  const notice = (p, jobId, code) => {
    run(
      "INSERT OR IGNORE INTO backup_notices VALUES(?,?,?,?,?,0)",
      code + "-" + (jobId || p.version),
      p.owner_id,
      jobId,
      code,
      clock(),
    );
    changed();
  };
  function defaults(user) {
    run(
      "INSERT OR IGNORE INTO backup_policy(id,owner_id,version,enabled,family_device_id,cloud_enabled,cloud_extra_cost_allowed,next_due,updated) VALUES(1,?,1,0,NULL,0,0,0,?)",
      user.id,
      clock(),
    );
    return policy();
  }
  function summary(user) {
    if (user.role !== "owner") return { unread: 0 };
    const p = defaults(user);
    return {
      configured: !!key,
      keyId: key?.id || null,
      version: p.version,
      enabled: p.enabled === 1,
      familyDeviceId: p.family_device_id,
      cloudConfigured: !!cloud,
      cloudEnabled: p.cloud_enabled === 1,
      cloudExtraCostAllowed: cloudAuthorized(p),
      nextDue: p.next_due,
      maxBytes: config.maxBytes || 536870912,
      busy: !!busy,
      devices: all(
        "SELECT id,name,platform,last_seen FROM devices WHERE user_id=? AND revoked=0 AND token_hash NOT LIKE 'local-coordinator:%'",
        user.id,
      ),
      jobs: all(
        "SELECT id,created,state,sha256,bytes,key_id keyId,file_count fileCount,source_bytes sourceBytes,error,confirmed FROM backup_jobs WHERE owner_id=? ORDER BY created DESC LIMIT 40",
        user.id,
      ).map((job) => ({
        ...job,
        deliveries: all(
          "SELECT target,state,attempts,verified,error FROM backup_deliveries WHERE job_id=?",
          job.id,
        ),
      })),
      notices: all(
        "SELECT id,job_id jobId,code,created,is_read isRead FROM backup_notices WHERE owner_id=? ORDER BY created DESC LIMIT 30",
        user.id,
      ),
    };
  }
  function queue(p) {
    const existing = get(
      "SELECT id FROM backup_jobs WHERE state IN ('queued','snapshotting')",
    );
    if (existing) return existing.id;
    const id = randomUUID();
    run(
      "INSERT INTO backup_jobs(id,owner_id,created,state,updated) VALUES(?,?,?,'queued',?)",
      id,
      p.owner_id,
      clock(),
      clock(),
    );
    return id;
  }
  function current(p) {
    const now = policy();
    return now?.enabled === 1 && now.version === p.version;
  }
  function removable(target, device) {
    const copies = all(
      "SELECT j.*,d.device_id,d.device_epoch,d.target_scope,d.state delivery_state,d.updated delivery_updated FROM backup_jobs j JOIN backup_deliveries d ON d.job_id=j.id WHERE d.target=? AND d.verified>0 AND d.state='verified' ORDER BY j.created DESC",
      target,
    ).filter((j) =>
      target === "cloud"
        ? j.target_scope === cloudScope
        : j.device_id === device.id && j.device_epoch === device.epoch,
    );
    const keep = retainedBackupIds(copies);
    return copies.filter(
      (j) => !keep.has(j.id) && clock() - j.created > 7 * DAY,
    );
  }
  async function cleanSpool() {
    const jobs = all(
      "SELECT * FROM backup_jobs WHERE confirmed>0 AND artifact IS NOT NULL ORDER BY created DESC",
    );
    // Keep the latest verified local spool copy. Unconfirmed data is never discarded.
    for (const job of jobs.slice(1)) {
      if (!ID.test(job.id) || job.artifact !== job.id + ".tbbackup") continue;
      await rm(join(root, job.artifact), { force: true });
      run("UPDATE backup_jobs SET artifact=NULL WHERE id=?", job.id);
    }
  }
  async function perform() {
    const p = policy();
    if (!p?.enabled || !key) return;
    controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 4 * 3600000);
    deadline.unref?.();
    try {
      if (clock() >= p.next_due) {
        transaction(() => {
          queue(p);
          run(
            "UPDATE backup_policy SET next_due=? WHERE id=1",
            nextBackupTime(clock()),
          );
        });
      }
      await cleanSpool();
      const job = get(
        "SELECT * FROM backup_jobs WHERE state='queued' ORDER BY created LIMIT 1",
      );
      if (job) {
        run(
          "UPDATE backup_jobs SET state='snapshotting',updated=? WHERE id=?",
          clock(),
          job.id,
        );
        changed();
        try {
          const pending = all(
            "SELECT bytes FROM backup_jobs WHERE confirmed=0 AND artifact IS NOT NULL",
          ).reduce((sum, j) => sum + j.bytes, 0);
          need(
            pending < 2 * (config.maxBytes || 536870912),
            "BACKUP_SPOOL_FULL",
          );
          const result = await archiveFactory({
            db,
            dataDir,
            outputDir: root,
            publicKey: config.publicKey,
            id: job.id,
            maxBytes: config.maxBytes || 536870912,
            signal: controller.signal,
          });
          run(
            "UPDATE backup_jobs SET state='ready',artifact=?,sha256=?,bytes=?,key_id=?,manifest_hash=?,source_bytes=?,file_count=?,error=NULL,updated=? WHERE id=?",
            result.name,
            result.sha256,
            result.bytes,
            result.keyId,
            result.manifestHash,
            result.sourceBytes,
            result.fileCount,
            clock(),
            job.id,
          );
        } catch (error) {
          const code = /^BACKUP_[A-Z_]+$/.test(error.code || error.message)
            ? error.code || error.message
            : "BACKUP_SNAPSHOT_FAILED";
          run(
            "UPDATE backup_jobs SET state='failed',error=?,updated=? WHERE id=?",
            code,
            clock(),
            job.id,
          );
          notice(p, job.id, code);
          run(
            "UPDATE backup_policy SET next_due=MIN(next_due,?) WHERE id=1",
            clock() + 3600000,
          );
        }
      }
      if (!current(p)) return;
      const ready = all(
        "SELECT * FROM backup_jobs WHERE state IN ('ready','confirmed') AND artifact IS NOT NULL ORDER BY created",
      );
      for (const job of ready) {
        if (!current(p) || controller.signal.aborted) break;
        if (!job.confirmed && clock() - job.created > 15 * 60000)
          notice(p, job.id, "BACKUP_WAITING_OFFSITE");
        const family =
            p.family_device_id &&
            get(
              "SELECT * FROM devices WHERE id=? AND revoked=0",
              p.family_device_id,
            ),
          delivery = get(
            "SELECT * FROM backup_deliveries WHERE job_id=? AND target='family'",
            job.id,
          ),
          cloudDelivery = get(
            "SELECT * FROM backup_deliveries WHERE job_id=? AND target='cloud'",
            job.id,
          );
        const familyActive =
            delivery?.state === "copying" &&
            delivery.lease_until > clock() &&
            delivery.policy_version === p.version &&
            delivery.device_id === p.family_device_id &&
            delivery.device_epoch === family?.epoch,
          familyRecent =
            family &&
            clock() - family.last_seen < 60000 &&
            clock() - job.created < 10 * 60000;
        if (
          cloudAuthorized(p) &&
          !(
            cloudDelivery?.verified && cloudDelivery.target_scope === cloudScope
          ) &&
          !familyActive &&
          !familyRecent &&
          (!cloudDelivery || clock() - cloudDelivery.updated >= 15 * 60000)
        ) {
          run(
            "INSERT INTO backup_deliveries(job_id,target,policy_version,state,attempts,target_scope,updated) VALUES(?,'cloud',?,'copying',1,?,?) ON CONFLICT(job_id,target) DO UPDATE SET policy_version=excluded.policy_version,state='copying',verified=0,target_scope=excluded.target_scope,attempts=attempts+1,updated=excluded.updated",
            job.id,
            p.version,
            cloudScope,
            clock(),
          );
          try {
            const result = await cloud.putAndVerify(
              { ...job, path: join(root, job.artifact) },
              { signal: controller.signal, extraCostAllowed: true },
            );
            if (!current(p)) break;
            need(
              result.verified === true &&
                result.sha256 === job.sha256 &&
                result.bytes === job.bytes,
              "BACKUP_CLOUD_VERIFY_FAILED",
            );
            confirm(job, "cloud");
          } catch (error) {
            run(
              "UPDATE backup_deliveries SET state='failed',error='BACKUP_CLOUD_FAILED',updated=? WHERE job_id=? AND target='cloud'",
              clock(),
              job.id,
            );
            notice(p, job.id, "BACKUP_CLOUD_FAILED");
          }
        }
      }
      if (current(p) && cloudAuthorized(p))
        for (const old of removable("cloud")) {
          if (!current(p) || controller.signal.aborted) break;
          if (clock() - old.delivery_updated < 15 * 60000) continue;
          try {
            await cloud.remove(old.id, {
              signal: controller.signal,
              extraCostAllowed: true,
            });
            if (current(p))
              run(
                "UPDATE backup_deliveries SET state='pruned',updated=? WHERE job_id=? AND target='cloud'",
                clock(),
                old.id,
              );
          } catch {
            run(
              "UPDATE backup_deliveries SET updated=? WHERE job_id=? AND target='cloud'",
              clock(),
              old.id,
            );
            notice(p, old.id, "BACKUP_RETENTION_FAILED");
          }
        }
    } finally {
      clearTimeout(deadline);
      controller = null;
      changed();
    }
  }
  function tick() {
    if (stopped || busy) return busy || Promise.resolve();
    busy = perform()
      .catch(() => {
        const p = policy();
        if (p) notice(p, null, "BACKUP_SERVICE_FAILED");
      })
      .finally(() => {
        busy = null;
      });
    return busy;
  }
  function confirm(job, target) {
    run(
      "UPDATE backup_deliveries SET state='verified',verified=?,error=NULL,updated=? WHERE job_id=? AND target=?",
      clock(),
      clock(),
      job.id,
      target,
    );
    run(
      "UPDATE backup_jobs SET state='confirmed',confirmed=CASE WHEN confirmed=0 THEN ? ELSE confirmed END,updated=? WHERE id=?",
      clock(),
      clock(),
      job.id,
    );
    run(
      "UPDATE backup_notices SET is_read=1 WHERE job_id=? AND code='BACKUP_WAITING_OFFSITE'",
      job.id,
    );
    changed();
  }
  async function handle({
    req,
    res,
    user,
    device,
    path,
    method,
    readJson,
    json,
  }) {
    if (path.startsWith("/api/runner/backups")) {
      const p = policy();
      need(
        p?.enabled &&
          device &&
          device.id === p.family_device_id &&
          device.user_id === p.owner_id &&
          !device.revoked,
        "备份接收设备未获授权",
        403,
      );
      if (path === "/api/runner/backups/claim" && method === "POST") {
        const b = await readJson(req);
        need(
          b.epoch === device.epoch && ID.test(b.claimId || ""),
          "备份接收设备版本已变化",
          409,
        );
        const job = get(
          "SELECT j.* FROM backup_jobs j LEFT JOIN backup_deliveries d ON d.job_id=j.id AND d.target='family' WHERE j.state IN ('ready','confirmed') AND j.artifact IS NOT NULL AND (d.verified IS NULL OR d.verified=0 OR d.device_id<>? OR d.device_epoch<>?) ORDER BY j.created LIMIT 1",
          device.id,
          device.epoch,
        );
        if (!job) {
          json(res, { job: null });
          return true;
        }
        let delivery = get(
          "SELECT * FROM backup_deliveries WHERE job_id=? AND target='family'",
          job.id,
        );
        if (
          delivery?.state === "copying" &&
          delivery.lease_until > clock() &&
          delivery.policy_version === p.version &&
          delivery.device_id === device.id &&
          delivery.device_epoch === device.epoch
        ) {
          if (delivery.lease_id !== b.claimId) {
            json(res, { job: null });
            return true;
          }
          json(res, {
            job: {
              id: job.id,
              sha256: job.sha256,
              bytes: job.bytes,
              keyId: job.key_id,
              created: job.created,
              leaseId: delivery.lease_id,
              leaseUntil: delivery.lease_until,
              policyVersion: p.version,
              epoch: device.epoch,
            },
          });
          return true;
        }
        const leaseId = b.claimId,
          until = clock() + 4 * 3600000;
        run(
          "INSERT INTO backup_deliveries(job_id,target,device_id,device_epoch,policy_version,state,lease_id,lease_until,attempts,updated) VALUES(?,'family',?,?,?,'copying',?,?,1,?) ON CONFLICT(job_id,target) DO UPDATE SET device_id=excluded.device_id,device_epoch=excluded.device_epoch,policy_version=excluded.policy_version,state='copying',lease_id=excluded.lease_id,lease_until=excluded.lease_until,attempts=attempts+1,updated=excluded.updated",
          job.id,
          device.id,
          device.epoch,
          p.version,
          leaseId,
          until,
          clock(),
        );
        json(res, {
          job: {
            id: job.id,
            sha256: job.sha256,
            bytes: job.bytes,
            keyId: job.key_id,
            created: job.created,
            leaseId,
            leaseUntil: until,
            policyVersion: p.version,
            epoch: device.epoch,
          },
        });
        return true;
      }
      if (path === "/api/runner/backups/retention" && method === "GET") {
        json(res, {
          epoch: device.epoch,
          policyVersion: p.version,
          remove: removable("family", device)
            .slice(0, 100)
            .map((j) => ({ id: j.id, sha256: j.sha256, bytes: j.bytes })),
        });
        return true;
      }
      if (
        path === "/api/runner/backups/retention/receipt" &&
        method === "POST"
      ) {
        const b = await readJson(req),
          eligible = removable("family", device);
        need(
          b.epoch === device.epoch &&
            b.policyVersion === p.version &&
            Array.isArray(b.removed) &&
            b.removed.length <= 100 &&
            b.removed.every(
              (item) =>
                item &&
                eligible.some(
                  (j) => j.id === item.id && j.sha256 === item.sha256,
                ),
            ),
          "备份保留规则已变化",
          409,
        );
        for (const item of b.removed)
          run(
            "UPDATE backup_deliveries SET state='pruned',updated=? WHERE job_id=? AND target='family'",
            clock(),
            item.id,
          );
        json(res, { accepted: true });
        return true;
      }
      const match =
        /^\/api\/runner\/backups\/([a-f0-9-]{36})\/(archive|receipt)$/.exec(
          path,
        );
      if (match) {
        const job = get("SELECT * FROM backup_jobs WHERE id=?", match[1]),
          delivery = get(
            "SELECT * FROM backup_deliveries WHERE job_id=? AND target='family'",
            match[1],
          );
        need(
          job &&
            delivery &&
            delivery.device_id === device.id &&
            delivery.device_epoch === device.epoch &&
            delivery.policy_version === p.version,
          "备份传输授权已变化",
          409,
        );
        if (match[2] === "archive" && method === "GET") {
          need(
            delivery.state === "copying" &&
              delivery.lease_until > clock() &&
              req.headers["x-tb-backup-lease"] === delivery.lease_id &&
              job.artifact === job.id + ".tbbackup",
            "备份传输许可无效",
            409,
          );
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": job.bytes,
            "Cache-Control": "no-store",
            "X-TB-Backup-SHA256": job.sha256,
          });
          await pipeline(createReadStream(join(root, job.artifact)), res);
          return true;
        }
        if (match[2] === "receipt" && method === "POST") {
          const b = await readJson(req);
          need(
            b.epoch === device.epoch &&
              b.policyVersion === p.version &&
              b.leaseId === delivery.lease_id &&
              b.sha256 === job.sha256 &&
              b.bytes === job.bytes &&
              b.verified === true,
            "备份校验回执无效",
            409,
          );
          need(
            delivery.state === "verified" ||
              (delivery.state === "copying" && delivery.lease_until > clock()),
            "备份传输许可已过期",
            409,
          );
          confirm(job, "family");
          json(res, { accepted: true });
          return true;
        }
      }
      return false;
    }
    if (!path.startsWith("/api/backups")) return false;
    need(user?.role === "owner", "仅平台所有者可以管理完整备份", 403);
    const p = defaults(user);
    if (path === "/api/backups" && method === "GET") {
      json(res, summary(user));
      return true;
    }
    if (path === "/api/backups" && method === "PUT") {
      const b = await readJson(req);
      need(
        b.version === p.version &&
          typeof b.enabled === "boolean" &&
          typeof b.cloudEnabled === "boolean" &&
          typeof b.cloudExtraCostAllowed === "boolean" &&
          (b.familyDeviceId === null || typeof b.familyDeviceId === "string"),
        "备份配置已变化，请重新核对",
        409,
      );
      need(!b.enabled || key, "请先在服务器配置备份加密公钥", 409);
      need(
        !b.familyDeviceId ||
          get(
            "SELECT 1 FROM devices WHERE id=? AND user_id=? AND revoked=0 AND token_hash NOT LIKE 'local-coordinator:%'",
            b.familyDeviceId,
            user.id,
          ),
        "只能选择自己的已配对电脑接收完整备份",
      );
      need(!b.cloudEnabled || cloud, "请先由部署管理员配置独立云端存储", 409);
      need(
        !b.cloudExtraCostAllowed ||
          (b.cloudEnabled &&
            (!p.cloud_extra_cost_allowed || p.cloud_scope !== cloudScope
              ? b.costConfirmation === "AUTHORIZE_CLOUD_BACKUP_COST"
              : true)),
        "启用云端费用需要单独确认",
      );
      need(
        !b.enabled ||
          b.familyDeviceId ||
          (b.cloudEnabled && b.cloudExtraCostAllowed),
        "至少配置一个可用的备份目标",
      );
      controller?.abort();
      run(
        "UPDATE backup_policy SET version=version+1,enabled=?,family_device_id=?,cloud_enabled=?,cloud_extra_cost_allowed=?,cloud_scope=?,next_due=?,updated=? WHERE id=1",
        b.enabled ? 1 : 0,
        b.familyDeviceId,
        b.cloudEnabled ? 1 : 0,
        b.cloudEnabled && b.cloudExtraCostAllowed ? 1 : 0,
        b.cloudEnabled && b.cloudExtraCostAllowed ? cloudScope : "",
        b.enabled ? clock() : 0,
        clock(),
      );
      changed();
      json(res, summary(user));
      return true;
    }
    if (path === "/api/backups/create" && method === "POST") {
      const b = await readJson(req);
      need(p.enabled && b.version === p.version, "请先启用并核对备份配置", 409);
      const id = queue(p);
      changed();
      json(res, { id, queued: true }, 202);
      return true;
    }
    if (path === "/api/backups/notices/read" && method === "POST") {
      run("UPDATE backup_notices SET is_read=1 WHERE owner_id=?", user.id);
      changed();
      json(res, { ok: true });
      return true;
    }
    return false;
  }
  return {
    handle,
    summary,
    unread: (user) =>
      user.role === "owner"
        ? get(
            "SELECT COUNT(*) n FROM backup_notices WHERE owner_id=? AND is_read=0",
            user.id,
          ).n
        : 0,
    start() {
      if (!stopped) return;
      stopped = false;
      const interrupted = all(
        "SELECT id,owner_id FROM backup_jobs WHERE state='snapshotting'",
      );
      run(
        "UPDATE backup_jobs SET state='failed',error='BACKUP_INTERRUPTED' WHERE state='snapshotting'",
      );
      for (const job of interrupted)
        notice({ owner_id: job.owner_id }, job.id, "BACKUP_INTERRUPTED");
      timer = setInterval(() => void tick(), 60000);
      timer.unref?.();
      void tick();
    },
    tick,
    async stop() {
      stopped = true;
      clearInterval(timer);
      controller?.abort();
      await busy;
    },
    root,
  };
}
