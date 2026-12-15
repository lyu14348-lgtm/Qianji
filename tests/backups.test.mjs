import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { platformFixture } from "./fixtures/platform.mjs";
import { createBackupArchive } from "../server/backup-archive.mjs";
import {
  nextBackupTime,
  retainedBackupIds,
  createBackups,
} from "../server/backups.mjs";
import { BackupReceiver } from "../runner/backup-receiver.mjs";
import {
  createCloudBackup,
  signBackupObject,
  normalizeCloudBackup,
} from "../server/backup-cloud.mjs";

const keys = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  }),
  secureDirectory = (path) => mkdir(path, { recursive: true, mode: 0o700 }),
  archiveFactory = (options) =>
    createBackupArchive({ ...options, secureDirectory });
const cloud = {
  endpoint: "https://storage.example.com",
  region: "us-east-1",
  bucket: "fixture-bucket",
  prefix: "threebody-fixture",
  accessKeyId: "FAKEACCESSKEY1234",
  secretAccessKey: "FAKE_SECRET_KEY_FOR_CODE_TESTS_ONLY",
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function configure(f, device, extra = {}) {
  const prior = (await f.owner("/backups")).data;
  return f.owner("/backups", "PUT", {
    version: prior.version,
    enabled: true,
    familyDeviceId: device?.deviceId || null,
    cloudEnabled: false,
    cloudExtraCostAllowed: false,
    ...extra,
  });
}
async function node(f) {
  const code = (await f.owner("/devices/pairing", "POST", {})).data.code;
  return (
    await f.client()("/runner/pair", "POST", {
      code,
      name: "Backup fixture computer",
      platform: "win32",
      release: "fixture",
    })
  ).data;
}
test("daily Singapore scheduling and retention keep recovery points rather than multiple copies from the same day", () => {
  assert.equal(
    new Date(nextBackupTime(Date.parse("2026-12-10T18:59:00Z"))).toISOString(),
    "2026-12-10T19:00:00.000Z",
  );
  assert.equal(
    new Date(nextBackupTime(Date.parse("2026-12-10T19:00:00Z"))).toISOString(),
    "2026-12-11T19:00:00.000Z",
  );
  const jobs = Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      created: Date.parse("2026-12-10T20:00:00Z") - i * 86400000,
      confirmed: 1,
    })),
    keep = retainedBackupIds(jobs);
  for (let i = 0; i < 7; i++) assert.ok(keep.has(String(i)));
  assert.ok(keep.size >= 7 && keep.size <= 11);
  assert.ok([...keep].some((id) => Number(id) > 14));
  assert.ok(!keep.has("39"));
  assert.equal(
    retainedBackupIds([{ id: "unverified", created: Date.now(), confirmed: 0 }])
      .size,
    0,
  );
});
test("only the platform owner can select their paired backup computer, and stale settings or unpaid cloud cannot enable uploads", async (t) => {
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey, cloud },
      backupArchiveFactory: archiveFactory,
      backupCloudFactory: () => ({
        putAndVerify() {
          throw new Error("Must not upload");
        },
        remove() {},
      }),
    }),
    device = await node(f);
  const initial = (await f.owner("/backups")).data;
  assert.equal(initial.enabled, false);
  assert.equal(initial.cloudExtraCostAllowed, false);
  assert.ok(!JSON.stringify(initial).includes(cloud.secretAccessKey));
  assert.equal((await configure(f, device)).status, 200);
  assert.equal(
    (
      await f.owner("/backups", "PUT", {
        version: initial.version,
        enabled: true,
        familyDeviceId: device.deviceId,
        cloudEnabled: false,
        cloudExtraCostAllowed: false,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await configure(f, device, {
        cloudEnabled: true,
        cloudExtraCostAllowed: true,
      })
    ).status,
    400,
  );
  assert.equal((await configure(f, { deviceId: randomUUID() })).status, 400);
  const user = randomUUID();
  f.app.db
    .prepare("INSERT INTO users VALUES(?,?,?,?,?)")
    .run(user, "Guest fixture", "FAKE_HASH", "member", "2026-12-10");
  const token = "b".repeat(64);
  f.app.db
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .run(sha(token), user, Date.now() + 60000);
  const response = await fetch(
    "http://127.0.0.1:" + f.app.server.address().port + "/api/backups",
    { headers: { Cookie: "tb_session=" + token } },
  );
  assert.equal(response.status, 403);
  await response.json();
});
test("family delivery verifies bytes on disk before acknowledging and survives a lost receipt response without redownloading", async (t) => {
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey },
      backupArchiveFactory: archiveFactory,
    }),
    device = await node(f);
  assert.equal((await configure(f, device)).status, 200);
  f.app.backups.start();
  await f.app.backups.tick();
  const ready = (await f.owner("/backups")).data.jobs[0];
  assert.equal(ready.state, "ready");
  assert.equal(ready.confirmed, 0);
  const directory = await mkdtemp(
    join(tmpdir(), "three-body-backup-receiver-code-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = {
      server: "https://fixture.invalid",
      deviceId: device.deviceId,
      token: device.token,
      epoch: 1,
      backupReceiver: { enabled: true, directory },
    },
    call = f.client();
  let failReceipt = true,
    downloads = 0;
  const request = async (path, body) => {
    const result = await call(
      "/runner" + path,
      body === undefined ? "GET" : "POST",
      body,
      device.token,
    );
    if (result.status >= 400)
      throw Object.assign(new Error("Fixture request failed"), {
        status: result.status,
      });
    if (
      path.endsWith("/receipt") &&
      !path.includes("/retention/") &&
      failReceipt
    ) {
      failReceipt = false;
      throw new Error("Lost receipt fixture");
    }
    return result.data;
  };
  const receiver = new BackupReceiver({
    loadConfig: async () => structuredClone(config),
    request,
    secureDirectory,
    download: async (url, options) => {
      downloads++;
      return fetch(
        "http://127.0.0.1:" +
          f.app.server.address().port +
          new URL(url).pathname,
        options,
      );
    },
  });
  receiver.stopped = false;
  await assert.rejects(() => receiver.receive(), /Lost receipt/);
  assert.equal((await f.owner("/backups")).data.jobs[0].state, "confirmed");
  await receiver.receive();
  assert.equal(downloads, 1);
  assert.equal(
    sha(await readFile(join(directory, ready.id + ".tbbackup"))),
    ready.sha256,
  );
  const receipt = JSON.parse(
    await readFile(join(directory, ready.id + ".receipt.json"), "utf8"),
  );
  assert.equal(receipt.verified, true);
  assert.ok(!JSON.stringify(receipt).includes(device.token));
  const state = (await f.owner("/backups")).data;
  const lease = randomUUID();
  assert.equal(
    (
      await f.owner(
        "/runner/backups/" + ready.id + "/receipt",
        "POST",
        {
          epoch: 1,
          policyVersion: state.version,
          leaseId: lease,
          sha256: ready.sha256,
          bytes: ready.bytes,
          verified: true,
        },
        device.token,
      )
    ).status,
    409,
  );
});
test("revoked or changed backup authority rejects receipts and a different computer cannot download the platform archive", async (t) => {
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey },
      backupArchiveFactory: archiveFactory,
    }),
    device = await node(f),
    other = await node(f);
  await configure(f, device);
  f.app.backups.start();
  await f.app.backups.tick();
  const call = f.client(),
    claimId = randomUUID(),
    first = (
      await call(
        "/runner/backups/claim",
        "POST",
        { epoch: 1, claimId },
        device.token,
      )
    ).data.job;
  assert.ok(first);
  const repeated = (
    await call(
      "/runner/backups/claim",
      "POST",
      { epoch: 1, claimId },
      device.token,
    )
  ).data.job;
  assert.equal(repeated.leaseUntil, first.leaseUntil);
  assert.equal(
    (
      await call(
        "/runner/backups/claim",
        "POST",
        { epoch: 1, claimId: randomUUID() },
        other.token,
      )
    ).status,
    403,
  );
  await configure(f, device);
  assert.equal(
    (
      await call(
        "/runner/backups/" + first.id + "/receipt",
        "POST",
        {
          epoch: 1,
          policyVersion: first.policyVersion,
          leaseId: claimId,
          sha256: first.sha256,
          bytes: first.bytes,
          verified: true,
        },
        device.token,
      )
    ).status,
    409,
  );
  assert.equal((await f.owner("/backups")).data.jobs[0].confirmed, 0);
});
test("offline family falls back to cloud only after an explicit cost grant and only verified cloud bytes confirm the job", async (t) => {
  let puts = 0;
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey, cloud },
      backupArchiveFactory: archiveFactory,
      backupCloudFactory: () => ({
        async putAndVerify(artifact, options) {
          puts++;
          assert.equal(options.extraCostAllowed, true);
          return {
            verified: true,
            sha256: artifact.sha256,
            bytes: artifact.bytes,
          };
        },
        async remove() {},
      }),
    }),
    device = await node(f);
  await configure(f, device, { cloudEnabled: true });
  f.app.backups.start();
  await f.app.backups.tick();
  f.app.db.prepare("UPDATE devices SET last_seen=0").run();
  await f.app.backups.tick();
  assert.equal(puts, 0);
  assert.equal(
    (
      await configure(f, device, {
        cloudEnabled: true,
        cloudExtraCostAllowed: true,
        costConfirmation: "AUTHORIZE_CLOUD_BACKUP_COST",
      })
    ).status,
    200,
  );
  await f.app.backups.tick();
  assert.ok(puts > 0);
  assert.equal((await f.owner("/backups")).data.jobs[0].state, "confirmed");
});
test("cloud backup uses conditional authenticated PUT and a full hash-checked GET; success status alone is insufficient", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "three-body-cloud-code-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = Buffer.from("encrypted fixture bytes"),
    path = join(directory, "fixture.tbbackup");
  await writeFile(path, bytes);
  const artifact = {
    id: randomUUID(),
    path,
    sha256: sha(bytes),
    bytes: bytes.length,
  };
  let calls = 0,
    corrupt = false;
  const adapter = createCloudBackup(cloud, {
    clock: () => Date.parse("2026-12-10T00:00:00Z"),
    transport: async (request) => {
      calls++;
      assert.match(
        request.headers.authorization,
        /AWS4-HMAC-SHA256 Credential=FAKEACCESSKEY1234\/20261210\/us-east-1\/s3\/aws4_request/,
      );
      if (request.method === "PUT") {
        assert.equal(request.headers["if-none-match"], "*");
        let received = Buffer.alloc(0);
        for await (const chunk of request.body)
          received = Buffer.concat([received, chunk]);
        assert.deepEqual(received, bytes);
        return { status: 200, body: Readable.from([]) };
      }
      return {
        status: 200,
        body: Readable.from([corrupt ? Buffer.from("changed") : bytes]),
      };
    },
  });
  await assert.rejects(
    () => adapter.putAndVerify(artifact),
    /COST_NOT_AUTHORIZED/,
  );
  assert.equal(calls, 0);
  assert.equal(
    (await adapter.putAndVerify(artifact, { extraCostAllowed: true })).verified,
    true,
  );
  corrupt = true;
  await assert.rejects(
    () => adapter.putAndVerify(artifact, { extraCostAllowed: true }),
    /VERIFY_FAILED/,
  );
  const signed = signBackupObject(cloud, {
    method: "GET",
    key: "threebody-fixture/" + artifact.id + ".tbbackup",
    sha256: sha(""),
    clock: () => Date.parse("2026-12-10T00:00:00Z"),
  });
  assert.ok(!JSON.stringify(signed).includes(cloud.secretAccessKey));
  assert.throws(() =>
    normalizeCloudBackup({ ...cloud, endpoint: "http://127.0.0.1" }),
  );
});
test("retention deletes only expired verified copies with matching local receipts, while keeping recent and unrelated files", async (t) => {
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey },
      backupArchiveFactory: archiveFactory,
    }),
    device = await node(f);
  await configure(f, device);
  const current = (await f.owner("/backups")).data,
    bytes = Buffer.from("RETENTION_FIXTURE_ONLY"),
    checksum = sha(bytes),
    ids = [];
  for (let day = 0; day < 40; day++) {
    const id = randomUUID(),
      created = Date.now() - day * 86400000;
    ids.push(id);
    f.app.db
      .prepare(
        "INSERT INTO backup_jobs(id,owner_id,created,state,sha256,bytes,confirmed,updated) VALUES(?,?,?,'confirmed',?,?,?,?)",
      )
      .run(id, f.user.id, created, checksum, bytes.length, created, created);
    f.app.db
      .prepare(
        "INSERT INTO backup_deliveries(job_id,target,device_id,device_epoch,policy_version,state,verified,updated) VALUES(?,'family',?,1,?,'verified',?,?)",
      )
      .run(id, device.deviceId, current.version, created, created);
  }
  const call = f.client(),
    request = async (path, body) => {
      const result = await call(
        "/runner" + path,
        body === undefined ? "GET" : "POST",
        body,
        device.token,
      );
      if (result.status >= 400)
        throw Object.assign(new Error("Fixture request failed"), {
          status: result.status,
        });
      return result.data;
    },
    plan = await request("/backups/retention");
  assert.ok(plan.remove.length > 0);
  assert.ok(!plan.remove.some((j) => j.id === ids[0]));
  const directory = await mkdtemp(join(tmpdir(), "three-body-retention-code-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = {
      server: "https://fixture.invalid",
      deviceId: device.deviceId,
      epoch: 1,
    },
    expired = plan.remove[0];
  await writeFile(join(directory, expired.id + ".tbbackup"), bytes);
  await writeFile(
    join(directory, expired.id + ".receipt.json"),
    JSON.stringify({
      ...config,
      id: expired.id,
      sha256: checksum,
      verified: true,
    }),
  );
  await writeFile(join(directory, ids[0] + ".tbbackup"), bytes);
  await writeFile(join(directory, "unrelated.txt"), "KEEP");
  const receiver = new BackupReceiver({
    loadConfig: async () => config,
    request,
    secureDirectory,
  });
  await receiver.retention(config, directory, new AbortController().signal);
  await assert.rejects(
    () => readFile(join(directory, expired.id + ".tbbackup")),
    /ENOENT/,
  );
  assert.equal(
    await readFile(join(directory, "unrelated.txt"), "utf8"),
    "KEEP",
  );
  assert.deepEqual(
    await readFile(join(directory, ids[0] + ".tbbackup")),
    bytes,
  );
  assert.equal(
    f.app.db
      .prepare(
        "SELECT state FROM backup_deliveries WHERE job_id=? AND target='family'",
      )
      .get(expired.id).state,
    "pruned",
  );
});
test("a changed cloud destination invalidates the previous fee authorization", async (t) => {
  let puts = 0;
  const f = await platformFixture(t, {
      backupConfig: { publicKey: keys.publicKey, cloud },
      backupArchiveFactory: archiveFactory,
      backupCloudFactory: () => ({
        async putAndVerify() {
          puts++;
        },
        async remove() {},
      }),
    }),
    device = await node(f);
  await configure(f, device, {
    cloudEnabled: true,
    cloudExtraCostAllowed: true,
    costConfirmation: "AUTHORIZE_CLOUD_BACKUP_COST",
  });
  f.app.db
    .prepare("UPDATE backup_policy SET next_due=?")
    .run(Date.now() + 86400000);
  const id = randomUUID();
  f.app.db
    .prepare(
      "INSERT INTO backup_jobs(id,owner_id,created,state,artifact,sha256,bytes,updated) VALUES(?,?,?,'ready',?,?,1,?)",
    )
    .run(
      id,
      f.user.id,
      Date.now() - 86400000,
      id + ".tbbackup",
      sha("fixture"),
      Date.now(),
    );
  f.app.db.prepare("UPDATE devices SET last_seen=0").run();
  const replacement = createBackups({
    db: f.app.db,
    transaction: (fn) => fn(),
    dataDir: f.dir,
    need: (ok, message) => {
      if (!ok) throw new Error(message);
    },
    changed: () => {},
    config: {
      publicKey: keys.publicKey,
      cloud: { ...cloud, bucket: "changed-fixture-bucket" },
    },
    archiveFactory,
    cloudFactory: () => ({
      async putAndVerify() {
        puts++;
      },
      async remove() {},
    }),
  });
  t.after(() => replacement.stop());
  assert.equal(replacement.summary(f.user).cloudExtraCostAllowed, false);
  replacement.start();
  await replacement.tick();
  assert.equal(puts, 0);
});
test("a corrupted family download never publishes a recovery file or sends a verified receipt", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "three-body-corrupt-receiver-code-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const identity = {
      server: "https://fixture.invalid",
      deviceId: randomUUID(),
      epoch: 1,
      token: "FAKE_TOKEN",
    },
    expected = Buffer.from("expected"),
    jobId = randomUUID();
  let receipts = 0;
  const receiver = new BackupReceiver({
    loadConfig: async () => ({
      ...identity,
      backupReceiver: { enabled: true, directory },
    }),
    secureDirectory,
    request: async (path, body) => {
      if (path === "/backups/claim")
        return {
          job: {
            id: jobId,
            leaseId: body.claimId,
            epoch: 1,
            policyVersion: 1,
            sha256: sha(expected),
            bytes: expected.length,
            keyId: sha("fixture-key"),
          },
        };
      receipts++;
      return {};
    },
    download: async () => new Response("CORRUPT!", { status: 200 }),
  });
  receiver.stopped = false;
  await assert.rejects(() => receiver.receive(), /HASH_MISMATCH/);
  assert.equal(receipts, 0);
  await assert.rejects(
    () => readFile(join(directory, jobId + ".tbbackup")),
    /ENOENT/,
  );
});
