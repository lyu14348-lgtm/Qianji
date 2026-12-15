import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCliIcon } from "../runner/cli-metadata.mjs";
test("CLI icon discovery reads only local manifest images and rejects external URLs and path traversal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "three-body-cli-logo-code-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exe = join(dir, "fixture.exe");
  await writeFile(exe, "fixture only; never executed");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(dir, "logo.png"), png);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ icon: "logo.png" }),
  );
  assert.equal((await readCliIcon(exe)).base64, png.toString("base64"));
  for (const icon of [
    "https://example.invalid/logo.png",
    "../secret.png",
    "logo.svg",
  ]) {
    await writeFile(join(dir, "package.json"), JSON.stringify({ icon }));
    assert.equal(await readCliIcon(exe), null);
  }
});
