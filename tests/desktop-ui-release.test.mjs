import { test } from "node:test";
import assert from "node:assert/strict";
import { newerInterface } from "../desktop/ui-release.mjs";
import bundled from "../desktop/bundled-ui.cjs";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

test("interface updates use only a newer release on the same coordinator", async () => {
  for (const [version, expected] of [
    ["0.22.10", "0.22.10"],
    ["0.23.0", "0.23.0"],
    ["1.0.0", "1.0.0"],
    ["0.22.2", null],
    ["0.21.100", null],
    ["0.22.2/redirect", null],
    [null, null],
  ]) {
    const value = await newerInterface(
      "https://example.invalid",
      "0.22.2",
      async (url, options) => {
        assert.equal(url, "https://example.invalid/api/health");
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        return Response.json({ ok: true, mode: "server", version });
      },
    );
    assert.equal(value, expected);
  }
  for (const reply of [
    () => {
      throw Error("offline");
    },
    () => Response.json({ ok: true, mode: "local", version: "2.0.0" }),
  ])
    assert.equal(
      await newerInterface("https://example.invalid", "0.22.2", reply),
      null,
    );
});

test("bundled page keeps its entry script pinned and never replaces a custom coordinator", async () => {
  if (existsSync("dist/index.html")) {
    const response = bundled.packagedDocument("dist");
    const html = await response.text();
    const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
    const hash = createHash("sha256").update(script).digest("base64");
    assert.ok(
      response.headers
        .get("content-security-policy")
        .includes("script-src 'sha256-" + hash + "';"),
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.ok(html.includes("wk-confirm-title"));
  }
  const other = "https://example.invalid";
  assert.equal(
    await bundled.loadInterface(
      { loadURL: (url) => url },
      other,
      ".",
      "0.22.2",
    ),
    other,
  );
});
