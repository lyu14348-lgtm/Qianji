import { randomUUID, createHash } from "node:crypto";
import { createWriteStream, createReadStream } from "node:fs";
import {
  readFile,
  writeFile,
  realpath,
  lstat,
  rm,
  rename,
  link,
  open,
} from "node:fs/promises";
import { resolve, join, isAbsolute } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { privateVerificationDirectory } from "./verification-snapshot.mjs";
const ID = /^[a-f0-9-]{36}$/,
  HEX = /^[a-f0-9]{64}$/;
const assert = (value, code) => {
  if (!value) throw new Error(code);
};
async function digest(path, signal) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path, { signal }))
    hash.update(bytes);
  return hash.digest("hex");
}
export async function validateBackupDirectory(
  config,
  directory,
  { secureDirectory = privateVerificationDirectory } = {},
) {
  assert(isAbsolute(directory || ""), "BACKUP_RECEIVER_PATH_INVALID");
  directory = resolve(directory);
  for (const entry of Object.values(config.workspaces || {})) {
    const path = resolve(entry.path);
    assert(
      directory !== path &&
        !directory.startsWith(path + "\\") &&
        !directory.startsWith(path + "/") &&
        !path.startsWith(directory + "\\") &&
        !path.startsWith(directory + "/"),
      "BACKUP_RECEIVER_INSIDE_WORKSPACE",
    );
  }
  await secureDirectory(directory);
  assert(
    (await realpath(directory)) === directory,
    "BACKUP_RECEIVER_LINK_FORBIDDEN",
  );
  return directory;
}
export class BackupReceiver {
  constructor({
    loadConfig,
    request,
    download = fetch,
    secureDirectory = privateVerificationDirectory,
    clock = Date.now,
  }) {
    Object.assign(this, {
      loadConfig,
      request,
      download,
      secureDirectory,
      clock,
    });
    this.stopped = true;
    this.nextAttempt = 0;
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), 60000);
    this.timer.unref?.();
    void this.tick();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.controller?.abort();
    await this.busy;
  }
  tick() {
    if (this.stopped || this.busy || this.clock() < this.nextAttempt)
      return this.busy || Promise.resolve();
    this.busy = this.receive()
      .catch(() => {
        this.nextAttempt = this.clock() + 60000;
      })
      .finally(() => {
        this.busy = null;
      });
    return this.busy;
  }
  async receive() {
    const config = await this.loadConfig(),
      receiver = config.backupReceiver;
    if (receiver?.enabled !== true) return;
    const directory = await validateBackupDirectory(
        config,
        receiver.directory,
        { secureDirectory: this.secureDirectory },
      ),
      statePath = join(directory, "receive-state.json");
    const identity = {
      server: config.server,
      deviceId: config.deviceId,
      epoch: config.epoch,
    };
    let state;
    try {
      state = JSON.parse(await readFile(statePath, "utf8"));
      assert(
        JSON.stringify(state.identity) === JSON.stringify(identity) &&
          ID.test(state.claimId),
        "BACKUP_RECEIVER_IDENTITY_CHANGED",
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      state = { identity, claimId: randomUUID() };
    }
    const persist = async () => {
      const temp = statePath + "." + randomUUID() + ".partial";
      await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
      await rename(temp, statePath);
    };
    await persist();
    if (this.stopped) return;
    this.controller = new AbortController();
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(4 * 3600000),
    ]);
    try {
      let job = state.job;
      if (!job) {
        const result = await this.request("/backups/claim", {
          epoch: config.epoch,
          claimId: state.claimId,
        });
        job = result.job;
        if (!job) {
          await this.retention(config, directory, signal);
          return;
        }
        state.job = job;
        await persist();
      }
      assert(
        ID.test(job.id) &&
          job.leaseId === state.claimId &&
          job.epoch === config.epoch &&
          Number.isInteger(job.policyVersion) &&
          HEX.test(job.sha256) &&
          Number.isSafeInteger(job.bytes) &&
          job.bytes > 0 &&
          job.bytes <= 8 * 1024 ** 3 + 16 * 1024 * 1024,
        "BACKUP_RECEIVER_JOB_INVALID",
      );
      const path = join(directory, job.id + ".tbbackup");
      let exists = false;
      try {
        const info = await lstat(path);
        assert(
          info.isFile() &&
            !info.isSymbolicLink() &&
            info.nlink === 1 &&
            info.size === job.bytes &&
            (await digest(path, signal)) === job.sha256,
          "BACKUP_LOCAL_FILE_CONFLICT",
        );
        exists = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!exists) {
        const temporary = join(
          directory,
          job.id + "." + randomUUID() + ".partial",
        );
        try {
          const result = await this.download(
            config.server + "/api/runner/backups/" + job.id + "/archive",
            {
              headers: {
                Authorization: "Bearer " + config.token,
                "X-TB-Backup-Lease": job.leaseId,
              },
              redirect: "error",
              signal,
            },
          );
          assert(
            result.status === 200 && result.body,
            "BACKUP_DOWNLOAD_FAILED",
          );
          let bytes = 0;
          const checker = new Transform({
            transform(chunk, _encoding, callback) {
              bytes += chunk.length;
              if (bytes > job.bytes)
                callback(new Error("BACKUP_DOWNLOAD_TOO_LARGE"));
              else callback(null, chunk);
            },
          });
          await pipeline(
            Readable.fromWeb(result.body),
            checker,
            createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
            { signal },
          );
          assert(
            bytes === job.bytes &&
              (await digest(temporary, signal)) === job.sha256,
            "BACKUP_DOWNLOAD_HASH_MISMATCH",
          );
          const file = await open(temporary, "r+");
          try {
            await file.sync();
          } finally {
            await file.close();
          }
          try {
            await link(temporary, path);
          } catch (error) {
            if (
              error.code !== "EEXIST" ||
              (await digest(path, signal)) !== job.sha256
            )
              throw error;
          }
        } finally {
          await rm(temporary, { force: true });
        }
      }
      const latest = await this.loadConfig();
      assert(
        latest.deviceId === config.deviceId &&
          latest.epoch === config.epoch &&
          latest.backupReceiver?.enabled &&
          resolve(latest.backupReceiver.directory) === directory,
        "BACKUP_RECEIVER_AUTHORITY_CHANGED",
      );
      const receipt = {
        ...identity,
        id: job.id,
        sha256: job.sha256,
        bytes: job.bytes,
        keyId: job.keyId,
        leaseId: job.leaseId,
        policyVersion: job.policyVersion,
        verified: true,
        verifiedAt: this.clock(),
      };
      const receiptPath = join(directory, job.id + ".receipt.json"),
        temp = receiptPath + "." + randomUUID() + ".partial";
      await writeFile(temp, JSON.stringify(receipt), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temp, receiptPath);
      await this.request("/backups/" + job.id + "/receipt", receipt);
      state = { identity, claimId: randomUUID() };
      await persist();
      await this.retention(config, directory, signal);
    } catch (error) {
      if ([401, 403, 409].includes(error.status)) {
        state = { identity, claimId: randomUUID() };
        await persist();
      }
      throw error;
    } finally {
      this.controller = null;
    }
  }
  async retention(config, directory, signal) {
    const plan = await this.request("/backups/retention");
    assert(
      plan.epoch === config.epoch &&
        Array.isArray(plan.remove) &&
        plan.remove.length <= 100,
      "BACKUP_RETENTION_PLAN_INVALID",
    );
    const removed = [];
    for (const entry of plan.remove) {
      signal.throwIfAborted();
      assert(
        ID.test(entry.id) && HEX.test(entry.sha256),
        "BACKUP_RETENTION_PLAN_INVALID",
      );
      const path = join(directory, entry.id + ".tbbackup"),
        receiptPath = join(directory, entry.id + ".receipt.json");
      let receipt;
      try {
        receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      assert(
        receipt.deviceId === config.deviceId &&
          receipt.epoch === config.epoch &&
          receipt.server === config.server &&
          receipt.id === entry.id &&
          receipt.sha256 === entry.sha256 &&
          receipt.verified === true,
        "BACKUP_RETENTION_RECEIPT_INVALID",
      );
      try {
        const info = await lstat(path);
        assert(
          info.isFile() &&
            !info.isSymbolicLink() &&
            info.nlink === 1 &&
            (await digest(path, signal)) === entry.sha256,
          "BACKUP_RETENTION_FILE_CHANGED",
        );
        await rm(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      removed.push({ id: entry.id, sha256: entry.sha256 });
    }
    if (removed.length) {
      await this.request("/backups/retention/receipt", {
        epoch: config.epoch,
        policyVersion: plan.policyVersion,
        removed,
      });
      for (const entry of removed)
        await rm(join(directory, entry.id + ".receipt.json"), { force: true });
    }
  }
}
