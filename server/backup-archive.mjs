import { DatabaseSync, backup } from "node:sqlite";
import {
  createHash,
  randomBytes,
  randomUUID,
  createPublicKey,
  createPrivateKey,
  publicEncrypt,
  privateDecrypt,
  createCipheriv,
  createDecipheriv,
  constants,
} from "node:crypto";
import {
  mkdir,
  lstat,
  realpath,
  open,
  readFile,
  writeFile,
  rm,
  rename,
} from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { join, resolve, dirname, isAbsolute } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { privateVerificationDirectory } from "../runner/verification-snapshot.mjs";
import { STORE_SCHEMA_VERSION } from "./store.mjs";

const MAGIC = Buffer.from("THREEBODY-BACKUP-1\n"),
  UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
  SHA = /^[a-f0-9]{64}$/;
export const BACKUP_LIMITS = { maxBytes: 512 * 1024 * 1024, maxFiles: 50000 };
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function ensure(value, code) {
  if (!value) throw Object.assign(new Error(code), { code });
}
function limits(value = {}) {
  const maxBytes = value.maxBytes ?? BACKUP_LIMITS.maxBytes,
    maxFiles = value.maxFiles ?? BACKUP_LIMITS.maxFiles;
  ensure(
    Number.isSafeInteger(maxBytes) &&
      maxBytes >= 1024 &&
      maxBytes <= 8 * 1024 ** 3 &&
      Number.isInteger(maxFiles) &&
      maxFiles >= 1 &&
      maxFiles <= 100000,
    "BACKUP_LIMIT_INVALID",
  );
  return { maxBytes, maxFiles };
}
export function backupPublicKey(value) {
  ensure(
    typeof value === "string" && !value.includes("PRIVATE KEY"),
    "BACKUP_PUBLIC_KEY_INVALID",
  );
  const key = createPublicKey(value);
  ensure(
    key.asymmetricKeyType === "rsa" &&
      key.asymmetricKeyDetails.modulusLength >= 3072 &&
      key.asymmetricKeyDetails.modulusLength <= 8192,
    "BACKUP_PUBLIC_KEY_INVALID",
  );
  const der = key.export({ type: "spki", format: "der" });
  return { key, id: hash(der) };
}
export async function fileDigest(path, signal) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal }))
    digest.update(chunk);
  return digest.digest("hex");
}
async function existingPath(path) {
  const full = resolve(path);
  ensure((await realpath(full)) === full, "BACKUP_PATH_LINK_FORBIDDEN");
  return full;
}
async function regular(path) {
  const info = await lstat(path);
  ensure(
    info.isFile() && !info.isSymbolicLink() && info.nlink === 1,
    "BACKUP_FILE_UNSAFE",
  );
  return info;
}
async function writeAll(file, bytes, position) {
  let offset = 0;
  while (offset < bytes.length) {
    const value = await file.write(
      bytes,
      offset,
      bytes.length - offset,
      position + offset,
    );
    ensure(value.bytesWritten > 0, "BACKUP_WRITE_FAILED");
    offset += value.bytesWritten;
  }
}
async function exact(file, length, position) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const value = await file.read(
      bytes,
      offset,
      length - offset,
      position + offset,
    );
    ensure(value.bytesRead > 0, "BACKUP_TRUNCATED");
    offset += value.bytesRead;
  }
  return bytes;
}
function frame(meta) {
  const bytes = Buffer.from(JSON.stringify(meta));
  ensure(bytes.length <= 4096, "BACKUP_FRAME_INVALID");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(bytes.length);
  return Buffer.concat([prefix, bytes]);
}
function archivePath(path) {
  return (
    path === "three-body.sqlite" ||
    /^files\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(path)
  );
}
function integrity(db) {
  ensure(
    db
      .prepare("PRAGMA integrity_check")
      .all()
      .every((row) => row.integrity_check === "ok"),
    "BACKUP_DATABASE_CORRUPT",
  );
  ensure(
    db.prepare("PRAGMA foreign_key_check").all().length === 0,
    "BACKUP_DATABASE_REFERENCES_INVALID",
  );
}
function tableExists(db, name) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(name);
}
export async function createBackupArchive({
  db,
  dataDir,
  outputDir,
  publicKey,
  id = randomUUID(),
  clock = Date.now,
  signal,
  secureDirectory = privateVerificationDirectory,
  ...requestedLimits
}) {
  const cap = limits(requestedLimits),
    pub = backupPublicKey(publicKey);
  ensure(UUID.test(id), "BACKUP_ID_INVALID");
  dataDir = await existingPath(dataDir);
  outputDir = resolve(outputDir);
  await secureDirectory(outputDir);
  await existingPath(outputDir);
  ensure(
    outputDir !== dataDir &&
      !dataDir.startsWith(outputDir + "/") &&
      !dataDir.startsWith(outputDir + "\\"),
    "BACKUP_OUTPUT_CONTAINS_SOURCE",
  );
  const stage = join(outputDir, "snapshot-" + id);
  await mkdir(stage, { mode: 0o700 });
  const database = join(stage, "three-body.sqlite"),
    temporary = join(outputDir, id + ".partial"),
    artifact = join(outputDir, id + ".tbbackup");
  let finished = false;
  try {
    await backup(db, database, { rate: 64 });
    const snapshot = new DatabaseSync(database, { readOnly: true });
    let entries;
    try {
      integrity(snapshot);
      const files = snapshot
        .prepare("SELECT id,size,sha256 FROM files ORDER BY id")
        .all();
      ensure(files.length + 1 <= cap.maxFiles, "BACKUP_TOO_MANY_FILES");
      entries = [
        { path: "three-body.sqlite", source: database },
        ...files.map((f) => {
          ensure(
            UUID.test(f.id) &&
              Number.isSafeInteger(f.size) &&
              f.size >= 0 &&
              SHA.test(f.sha256),
            "BACKUP_FILE_RECORD_INVALID",
          );
          return {
            path: "files/" + f.id,
            source: join(dataDir, "files", f.id),
            size: f.size,
            sha256: f.sha256,
          };
        }),
      ];
    } finally {
      snapshot.close();
    }
    const manifest = [];
    let total = 0;
    const key = randomBytes(32),
      iv = randomBytes(12),
      created = new Date(clock()).toISOString();
    const header = Buffer.from(
      JSON.stringify({
        revision: 1,
        id,
        created,
        keyId: pub.id,
        cipher: "aes-256-gcm",
        wrapping: "rsa-oaep-sha256",
        compression: "gzip",
        iv: iv.toString("base64"),
        wrappedKey: publicEncrypt(
          {
            key: pub.key,
            oaepHash: "sha256",
            padding: constants.RSA_PKCS1_OAEP_PADDING,
          },
          key,
        ).toString("base64"),
      }),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    const prefix = Buffer.concat([MAGIC, length, header]);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(prefix);
    async function* frames() {
      for (const entry of entries) {
        signal?.throwIfAborted();
        await existingPath(entry.source);
        const before = await regular(entry.source),
          digest = await fileDigest(entry.source, signal);
        total += before.size;
        ensure(total <= cap.maxBytes, "BACKUP_TOO_LARGE");
        ensure(
          entry.size === undefined ||
            (entry.size === before.size && entry.sha256 === digest),
          "BACKUP_SOURCE_CHANGED",
        );
        const meta = { path: entry.path, size: before.size, sha256: digest };
        manifest.push(meta);
        yield frame(meta);
        const file = await open(entry.source, "r");
        try {
          const actual = await file.stat(),
            streamDigest = createHash("sha256");
          ensure(
            actual.ino === before.ino &&
              actual.dev === before.dev &&
              actual.size === before.size &&
              actual.mtimeMs === before.mtimeMs,
            "BACKUP_SOURCE_CHANGED",
          );
          let position = 0;
          while (position < before.size) {
            signal?.throwIfAborted();
            const bytes = await exact(
              file,
              Math.min(65536, before.size - position),
              position,
            );
            position += bytes.length;
            streamDigest.update(bytes);
            yield bytes;
          }
          const after = await file.stat();
          ensure(
            streamDigest.digest("hex") === digest &&
              actual.size === after.size &&
              actual.mtimeMs === after.mtimeMs &&
              actual.ctimeMs === after.ctimeMs,
            "BACKUP_SOURCE_CHANGED",
          );
        } finally {
          await file.close();
        }
      }
      yield frame({
        end: true,
        count: manifest.length,
        total,
        manifestHash: hash(JSON.stringify(manifest)),
      });
    }
    const envelope = new Transform({
      construct(callback) {
        this.push(prefix);
        callback();
      },
      transform(chunk, _encoding, callback) {
        callback(null, chunk);
      },
      flush(callback) {
        this.push(cipher.getAuthTag());
        callback();
      },
    });
    await pipeline(
      Readable.from(frames()),
      createGzip({ level: 6 }),
      cipher,
      envelope,
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    key.fill(0);
    ensure(
      (await lstat(temporary)).size <= cap.maxBytes + 16 * 1024 * 1024,
      "BACKUP_ARCHIVE_TOO_LARGE",
    );
    const file = await open(temporary, "r+");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await lstat(artifact);
      ensure(false, "BACKUP_ALREADY_EXISTS");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await rename(temporary, artifact);
    finished = true;
    return {
      id,
      created,
      path: artifact,
      name: id + ".tbbackup",
      keyId: pub.id,
      sha256: await fileDigest(artifact, signal),
      bytes: (await lstat(artifact)).size,
      manifestHash: hash(JSON.stringify(manifest)),
      fileCount: manifest.length,
      sourceBytes: total,
      encrypted: true,
    };
  } finally {
    ensure(
      dirname(stage) === outputDir &&
        /^snapshot-[a-f0-9-]{36}$/.test(stage.split(/[\\/]/).at(-1)),
      "BACKUP_CLEANUP_PATH_INVALID",
    );
    await rm(stage, { recursive: true, force: true });
    if (!finished) await rm(temporary, { force: true });
  }
}

function quarantine(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const table of [
      "harmony_push_queue",
      "harmony_push_devices",
      "sessions",
      "device_pairings",
      "invites",
      "email_challenges",
      "friend_codes",
      "provider_snapshots",
    ])
      if (tableExists(db, table)) db.exec("DELETE FROM " + table);
    if (tableExists(db, "devices"))
      db.exec("UPDATE devices SET revoked=1,epoch=epoch+1,last_seen=0");
    if (tableExists(db, "automation_policies"))
      db.exec("UPDATE automation_policies SET enabled=0,version=version+1");
    if (tableExists(db, "execution_grants"))
      db.exec("UPDATE execution_grants SET enabled=0,version=version+1");
    // Keep the historical bindings for audits. A reconnected desktop must
    // never revive old authority, pending approvals or in-flight effects.
    if (tableExists(db, "desktop_workspaces"))
      db.exec("UPDATE desktop_workspaces SET active=0");
    if (tableExists(db, "agent_access"))
      db.exec("UPDATE agent_access SET state='revoked',version=version+1");
    if (tableExists(db, "command_grants"))
      db.exec("UPDATE command_grants SET enabled=0,version=version+1");
    if (tableExists(db, "computer_operations"))
      db.exec(
        "UPDATE computer_operations SET state=CASE WHEN state='running' THEN 'outcome_unknown' ELSE 'cancelled' END WHERE state IN ('pending','approved','running')",
      );
    if (tableExists(db, "verification_profiles"))
      db.exec(
        "UPDATE verification_profiles SET enabled=0,auto_accept=0,version=version+1",
      );
    if (tableExists(db, "backup_policy"))
      db.exec("UPDATE backup_policy SET enabled=0,version=version+1");
    if (tableExists(db, "task_runs"))
      db.exec(
        "UPDATE task_runs SET state='outcome_unknown' WHERE state IN ('assigned','running','cancel_requested')",
      );
    if (tableExists(db, "discussion_jobs")) {
      db.exec(
        "UPDATE deliveries SET status='outcome_unknown' WHERE EXISTS(SELECT 1 FROM discussion_jobs j WHERE j.message_id=deliveries.message_id AND j.agent_id=deliveries.member_id AND j.state IN ('waiting_device','running'))",
      );
      db.exec(
        "UPDATE discussion_jobs SET state='outcome_unknown',lease_id=NULL,lease_until=0 WHERE state IN ('waiting_device','running')",
      );
    }
    if (tableExists(db, "tasks"))
      db.exec(
        "UPDATE tasks SET state='blocked',version=version+1 WHERE state IN ('queued','ready','assigned','running','verifying','pausing')",
      );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export async function restoreBackupArchive({
  archive,
  destination,
  privateKey,
  passphrase,
  expectedSha256,
  sourceStopped = false,
  signal,
  secureDirectory = privateVerificationDirectory,
  ...requestedLimits
}) {
  ensure(sourceStopped === true, "BACKUP_SOURCE_STOP_CONFIRMATION_REQUIRED");
  const cap = limits(requestedLimits);
  ensure(isAbsolute(destination || ""), "BACKUP_RESTORE_PATH_INVALID");
  destination = resolve(destination);
  const parent = await existingPath(dirname(destination));
  ensure(destination !== parent, "BACKUP_RESTORE_PATH_INVALID");
  try {
    await lstat(destination);
    ensure(false, "BACKUP_RESTORE_TARGET_EXISTS");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  archive = await existingPath(archive);
  const info = await regular(archive);
  ensure(
    info.size <= cap.maxBytes + 16 * 1024 * 1024 &&
      info.size > MAGIC.length + 20,
    "BACKUP_ARCHIVE_SIZE_INVALID",
  );
  ensure(
    SHA.test(expectedSha256 || "") &&
      (await fileDigest(archive, signal)) === expectedSha256,
    "BACKUP_TRUSTED_CHECKSUM_REQUIRED",
  );
  const source = await open(archive, "r");
  let stage, payload, output;
  try {
    const opened = await source.stat();
    ensure(
      opened.ino === info.ino &&
        opened.dev === info.dev &&
        opened.size === info.size &&
        opened.ctimeMs === info.ctimeMs &&
        opened.mtimeMs === info.mtimeMs,
      "BACKUP_SOURCE_CHANGED",
    );
    const pre = await exact(source, MAGIC.length + 4, 0);
    ensure(
      pre.subarray(0, MAGIC.length).equals(MAGIC),
      "BACKUP_FORMAT_INVALID",
    );
    const length = pre.readUInt32BE(MAGIC.length);
    ensure(length > 0 && length <= 16384, "BACKUP_HEADER_INVALID");
    const headerBytes = await exact(source, length, pre.length),
      prefix = Buffer.concat([pre, headerBytes]),
      header = JSON.parse(headerBytes.toString("utf8"));
    ensure(
      header.revision === 1 &&
        UUID.test(header.id) &&
        header.cipher === "aes-256-gcm" &&
        header.wrapping === "rsa-oaep-sha256" &&
        header.compression === "gzip" &&
        SHA.test(header.keyId) &&
        typeof header.iv === "string" &&
        typeof header.wrappedKey === "string",
      "BACKUP_HEADER_INVALID",
    );
    const ownerKey = createPrivateKey({ key: privateKey, passphrase });
    const pub = backupPublicKey(
      createPublicKey(ownerKey).export({ type: "spki", format: "pem" }),
    );
    ensure(pub.id === header.keyId, "BACKUP_RECOVERY_KEY_MISMATCH");
    const iv = Buffer.from(header.iv, "base64"),
      wrapped = Buffer.from(header.wrappedKey, "base64");
    ensure(iv.length === 12 && wrapped.length <= 1024, "BACKUP_HEADER_INVALID");
    const key = privateDecrypt(
      {
        key: ownerKey,
        oaepHash: "sha256",
        padding: constants.RSA_PKCS1_OAEP_PADDING,
      },
      wrapped,
    );
    ensure(key.length === 32, "BACKUP_CONTENT_KEY_INVALID");
    const tag = await exact(source, 16, info.size - 16),
      decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(prefix);
    decipher.setAuthTag(tag);
    stage = join(parent, ".three-body-restore-" + randomUUID());
    await secureDirectory(stage);
    payload = join(stage, "authenticated-payload");
    let expanded = 0;
    const limiter = new Transform({
      transform(chunk, _enc, callback) {
        expanded += chunk.length;
        if (expanded > cap.maxBytes + cap.maxFiles * 4100)
          callback(new Error("BACKUP_EXPANSION_LIMIT"));
        else callback(null, chunk);
      },
    });
    await pipeline(
      createReadStream(archive, {
        fd: source.fd,
        autoClose: false,
        start: prefix.length,
        end: info.size - 17,
      }),
      decipher,
      createGunzip(),
      limiter,
      createWriteStream(payload, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    key.fill(0);
    // Do not extract unauthenticated plaintext: the GCM tag and gzip stream have
    // both completed successfully before the frame parser sees any archive path.
    output = join(stage, "restored");
    await mkdir(output, { mode: 0o700 });
    await mkdir(join(output, "files"), { mode: 0o700 });
    const body = await open(payload, "r"),
      manifest = [];
    let position = 0,
      total = 0;
    try {
      while (true) {
        signal?.throwIfAborted();
        const size = (await exact(body, 4, position)).readUInt32BE();
        position += 4;
        ensure(size > 0 && size <= 4096, "BACKUP_FRAME_INVALID");
        const meta = JSON.parse(
          (await exact(body, size, position)).toString("utf8"),
        );
        position += size;
        if (meta.end === true) {
          ensure(
            meta.count === manifest.length &&
              meta.total === total &&
              meta.manifestHash === hash(JSON.stringify(manifest)) &&
              position === expanded,
            "BACKUP_MANIFEST_INVALID",
          );
          break;
        }
        ensure(
          archivePath(meta.path) &&
            Number.isSafeInteger(meta.size) &&
            meta.size >= 0 &&
            SHA.test(meta.sha256) &&
            !manifest.some((m) => m.path === meta.path),
          "BACKUP_FRAME_INVALID",
        );
        total += meta.size;
        ensure(
          total <= cap.maxBytes && manifest.length < cap.maxFiles,
          "BACKUP_LIMIT_EXCEEDED",
        );
        const file = await open(
            join(output, ...meta.path.split("/")),
            "wx",
            0o600,
          ),
          digest = createHash("sha256");
        try {
          let offset = 0;
          while (offset < meta.size) {
            signal?.throwIfAborted();
            const bytes = await exact(
              body,
              Math.min(65536, meta.size - offset),
              position,
            );
            digest.update(bytes);
            await writeAll(file, bytes, offset);
            position += bytes.length;
            offset += bytes.length;
          }
          await file.sync();
        } finally {
          await file.close();
        }
        ensure(
          digest.digest("hex") === meta.sha256,
          "BACKUP_FILE_HASH_MISMATCH",
        );
        manifest.push({
          path: meta.path,
          size: meta.size,
          sha256: meta.sha256,
        });
      }
    } finally {
      await body.close();
    }
    ensure(
      manifest.some((m) => m.path === "three-body.sqlite"),
      "BACKUP_DATABASE_MISSING",
    );
    const database = new DatabaseSync(join(output, "three-body.sqlite"));
    try {
      integrity(database);
      ensure(
        tableExists(database, "schema_version") &&
          database
            .prepare("SELECT MAX(version) version FROM schema_version")
            .get().version <= STORE_SCHEMA_VERSION,
        "BACKUP_SCHEMA_UNSUPPORTED",
      );
      const files = database.prepare("SELECT id,size,sha256 FROM files").all();
      ensure(files.length + 1 === manifest.length, "BACKUP_FILES_INCOMPLETE");
      for (const file of files)
        ensure(
          manifest.some(
            (m) =>
              m.path === "files/" + file.id &&
              m.size === file.size &&
              m.sha256 === file.sha256,
          ),
          "BACKUP_FILES_INCOMPLETE",
        );
      const checked = createHash("sha256");
      for (let offset = 0; offset < info.size;) {
        signal?.throwIfAborted();
        const bytes = await exact(
          source,
          Math.min(65536, info.size - offset),
          offset,
        );
        offset += bytes.length;
        checked.update(bytes);
      }
      const finalInfo = await source.stat();
      ensure(
        checked.digest("hex") === expectedSha256 &&
          finalInfo.size === opened.size &&
          finalInfo.ctimeMs === opened.ctimeMs &&
          finalInfo.mtimeMs === opened.mtimeMs,
        "BACKUP_SOURCE_CHANGED",
      );
      quarantine(database);
      integrity(database);
      database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      database.close();
    }
    await writeFile(
      join(output, "RESTORE-QUARANTINE.json"),
      JSON.stringify({
        revision: 1,
        backupId: header.id,
        keyId: header.keyId,
        created: header.created,
        restoredAt: new Date().toISOString(),
        sourceStoppedConfirmed: true,
        oldSessionsRemoved: true,
        devicesRevoked: true,
        automaticDispatchDisabled: true,
      }),
      { flag: "wx", mode: 0o600 },
    );
    try {
      await lstat(destination);
      ensure(false, "BACKUP_RESTORE_TARGET_EXISTS");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await rename(output, destination);
    return {
      destination,
      backupId: header.id,
      keyId: header.keyId,
      fileCount: manifest.length,
      sourceBytes: total,
      quarantined: true,
      started: false,
    };
  } finally {
    await source.close();
    if (stage) {
      ensure(
        dirname(stage) === parent &&
          /^\.three-body-restore-[a-f0-9-]{36}$/.test(
            stage.split(/[\\/]/).at(-1),
          ),
        "BACKUP_CLEANUP_PATH_INVALID",
      );
      await rm(stage, { recursive: true, force: true });
    }
  }
}
