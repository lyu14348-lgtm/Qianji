import { createRequire } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import policy from "../desktop/url-policy.cjs";
test("desktop coordinator accepts only explicit origins; official login cannot be spoofed", () => {
  assert.equal(
    policy.coordinatorOrigin("http://127.0.0.1:4318"),
    "http://127.0.0.1:4318",
  );
  assert.equal(
    policy.coordinatorOrigin("https://qianji.example.org"),
    "https://qianji.example.org",
  );
  for (const value of [
    "http://example.invalid",
    "file:///C:/test",
    "javascript:alert(1)",
    "https://example.invalid/path",
    "https://user:pass@example.invalid",
    "https://example.invalid/#token",
  ])
    assert.throws(() => policy.coordinatorOrigin(value));
  assert.equal(
    policy.officialLogin("https://auth.openai.com/codex/device"),
    true,
  );
  assert.equal(
    policy.officialLogin("https://auth.openai.com.evil.invalid/"),
    false,
  );
  assert.equal(
    policy.officialLogin("https://auth.openai.com@evil.invalid/"),
    false,
  );
  assert.equal(policy.officialLogin("http://auth.openai.com/"), false);
});

test("community builds never migrate saved connections to an external service", () => {
  const { startupConnection, DEFAULT_SERVER } = createRequire(import.meta.url)("../desktop/connection-policy.cjs");
  assert.equal(DEFAULT_SERVER, null);
  for (const url of [null, "http://127.0.0.1:4318", "https://self-hosted.example.invalid"]) {
    assert.deepEqual(startupConnection(url), { url, migrated: false });
  }
});
