import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveDeviceConfig, loadDeviceConfig } from "../../runner/vault.mjs";
test("Windows runner vault encrypts with actual current-user DPAPI, round trips without plaintext token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "three-body-vault-"));
  try {
    const path = join(dir, "device.json");
    const value = {
      token: "fixture-device-secret-only",
      deviceId: "fixture-device",
      server: "http://127.0.0.1:4318",
      epoch: 1,
    };
    await saveDeviceConfig(path, value);
    assert.deepEqual(await loadDeviceConfig(path), value);
    const onDisk = await readFile(path, "utf8");
    if (process.platform === "win32") {
      assert.ok(onDisk.includes("windows-dpapi-current-user"));
      assert.ok(
        !Buffer.from(JSON.parse(onDisk).payload, "base64").includes(
          Buffer.from(value.token),
        ),
      );
    }
    assert.ok(!onDisk.includes(value.token));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
