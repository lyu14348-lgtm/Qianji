import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  writeFile,
  readdir,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../server/store.mjs";
import {
  backupPublicKey,
  createBackupArchive,
  restoreBackupArchive,
} from "../server/backup-archive.mjs";
const keys = generateKeyPairSync("rsa", {
  modulusLength: 3072,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: {
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "FAKE fixture recovery passphrase",
  },
});
const secureDirectory = (path) => mkdir(path, { recursive: true, mode: 0o700 });
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "three-body-backup-code-")),
    data = join(root, "data"),
    out = join(root, "backups");
  await mkdir(data);
  const { db } = openStore(data);
  t.after(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const user = randomUUID(),
    channel = randomUUID(),
    file = randomUUID(),
    bytes = Buffer.from("FAKE private attachment fixture");
  db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run(
    user,
    "Fixture owner",
    "FAKE_HASH",
    "owner",
    "2026-12-10",
  );
  db.prepare("INSERT INTO channels VALUES(?,?,?,?)").run(
    channel,
    "Fixture group",
    "group",
    "2026-12-10",
  );
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
    "FAKE_SESSION",
    user,
    9999999999999,
  );
  db.prepare("INSERT INTO files VALUES(?,?,?,?,?,?,?)").run(
    file,
    channel,
    user,
    "fixture.txt",
    bytes.length,
    digest(bytes),
    "2026-12-10",
  );
  await writeFile(join(data, "files", file), bytes);
  return {
    root,
    data,
    out,
    db,
    file,
    bytes,
    create: (extra = {}) =>
      createBackupArchive({
        db,
        dataDir: data,
        outputDir: out,
        publicKey: keys.publicKey,
        secureDirectory,
        ...extra,
      }),
    restore: (backup, extra = {}) =>
      restoreBackupArchive({
        archive: backup.path,
        expectedSha256: backup.sha256,
        destination: join(root, "restored"),
        privateKey: keys.privateKey,
        passphrase: "FAKE fixture recovery passphrase",
        sourceStopped: true,
        secureDirectory,
        ...extra,
      }),
  };
}
test("encrypted backups include a consistent database and attachments, and restore into quarantine only", async (t) => {
  const f = await fixture(t),
    backup = await f.create();
  assert.equal(backup.fileCount, 2);
  assert.equal(backup.keyId, backupPublicKey(keys.publicKey).id);
  const bytes = await readFile(backup.path);
  assert.ok(!bytes.includes(f.bytes));
  assert.ok(!bytes.includes(Buffer.from("FAKE_SESSION")));
  const result = await f.restore(backup);
  assert.equal(result.quarantined, true);
  assert.equal(result.started, false);
  assert.deepEqual(
    await readFile(join(result.destination, "files", f.file)),
    f.bytes,
  );
  const recovered = new DatabaseSync(
    join(result.destination, "three-body.sqlite"),
    { readOnly: true },
  );
  try {
    assert.equal(
      recovered.prepare("SELECT COUNT(*) n FROM sessions").get().n,
      0,
    );
    assert.equal(recovered.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
    assert.equal(
      recovered.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
  } finally {
    recovered.close();
  }
  assert.equal(
    JSON.parse(
      await readFile(
        join(result.destination, "RESTORE-QUARANTINE.json"),
        "utf8",
      ),
    ).automaticDispatchDisabled,
    true,
  );
  await assert.rejects(() => f.restore(backup), /TARGET_EXISTS/);
});
test("modified ciphertext, wrong keys, missing trusted hashes and absent stop confirmation never publish a restored directory", async (t) => {
  const f = await fixture(t),
    backup = await f.create();
  await assert.rejects(
    () => f.restore(backup, { sourceStopped: false }),
    /STOP_CONFIRMATION/,
  );
  await assert.rejects(
    () => f.restore(backup, { expectedSha256: undefined }),
    /TRUSTED_CHECKSUM/,
  );
  await assert.rejects(() => f.restore(backup, { passphrase: "wrong" }));
  const bytes = await readFile(backup.path);
  bytes[bytes.length - 17] ^= 1;
  await writeFile(backup.path, bytes);
  await assert.rejects(() => f.restore(backup), /TRUSTED_CHECKSUM/);
  await assert.rejects(() =>
    f.restore(backup, { expectedSha256: digest(bytes) }),
  );
  assert.ok(!(await readdir(f.root)).includes("restored"));
  assert.ok(
    !(await readdir(f.root)).some((name) =>
      name.startsWith(".three-body-restore-"),
    ),
  );
});
test("backup registration rejects recovery private keys and leaves no apparently successful archive", async (t) => {
  const f = await fixture(t);
  assert.throws(() => backupPublicKey(keys.privateKey), /PUBLIC_KEY_INVALID/);
  await assert.rejects(
    () => f.create({ publicKey: keys.privateKey }),
    /PUBLIC_KEY_INVALID/,
  );
});
test("missing, mismatched or linked attachments and oversized snapshots cannot become successful backups", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.data, "files", f.file), "CHANGED");
  await assert.rejects(() => f.create(), /SOURCE_CHANGED/);
  assert.ok(
    !(await readdir(f.out)).some(
      (name) => name.endsWith(".tbbackup") || name.endsWith(".partial"),
    ),
  );
  await writeFile(join(f.data, "files", f.file), f.bytes);
  await assert.rejects(() => f.create({ maxBytes: 1024 }), /TOO_LARGE/);
  const file = join(f.data, "files", f.file);
  await rm(file);
  const outside = join(f.root, "outside");
  await writeFile(outside, f.bytes);
  if (process.platform !== "win32") {
    await symlink(outside, file);
    await assert.rejects(() => f.create(), /LINK_FORBIDDEN|UNSAFE/);
  } else await assert.rejects(() => f.create());
});
