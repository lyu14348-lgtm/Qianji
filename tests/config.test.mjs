import { test } from "node:test";
import assert from "node:assert/strict";
import { readServerConfig } from "../server/config.mjs";
import { platformFixture } from "./fixtures/platform.mjs";
import { request } from "node:http";

test("server configuration defaults to loopback and requires explicit LAN HTTP and public binding", () => {
  assert.equal(readServerConfig({}).host, "127.0.0.1");
  assert.equal(
    readServerConfig({ TB_PUBLIC_ORIGIN: "https://threebody.example.com" })
      .origins[0],
    "https://threebody.example.com",
  );
  assert.throws(
    () => readServerConfig({ TB_BIND_HOST: "0.0.0.0" }),
    /requires TB_PUBLIC_ORIGIN/,
  );
  assert.throws(
    () => readServerConfig({ TB_BIND_HOST: "8.8.8.8" }),
    /TB_BIND_HOST/,
  );
  for (const origin of [
    "http://example.com",
    "http://192.168.1.4:4318",
    "https://example.com/",
    "https://user:password@example.com",
    "https://example.com/path",
  ])
    assert.throws(() => readServerConfig({ TB_PUBLIC_ORIGIN: origin }));
  assert.throws(() =>
    readServerConfig({
      TB_PUBLIC_ORIGIN: "http://example.com",
      TB_ALLOW_LAN_HTTP: "true",
    }),
  );
  const lan = readServerConfig({
    TB_BIND_HOST: "0.0.0.0",
    TB_PUBLIC_ORIGIN: "http://192.168.1.4:4318",
    TB_ALLOW_LAN_HTTP: "true",
  });
  assert.equal(lan.host, "0.0.0.0");
  assert.deepEqual(lan.origins, ["http://192.168.1.4:4318"]);
  assert.throws(
    () => readServerConfig({ TB_MAX_CONCURRENT: "4" }),
    /TB_MAX_CONCURRENT/,
  );
});

test("a configured native origin works without widening accepted browser origins or hostnames", async (t) => {
  const f = await platformFixture(t, {
    origins: ["https://threebody.example.com", "http://127.0.0.1:4173"],
  });
  assert.equal(
    (
      await f.owner("/state", "GET", undefined, undefined, {
        Host: "threebody.example.com",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.owner(
        "/channels",
        "POST",
        { name: "native origin", kind: "group", members: ["agent-codex"] },
        undefined,
        {
          Origin: "https://threebody.example.com",
          Host: "threebody.example.com",
        },
      )
    ).status,
    201,
  );
  async function withHost(host) {
    return await new Promise((resolve, reject) => {
      const probe = request(
        {
          hostname: "127.0.0.1",
          port: f.app.server.address().port,
          path: "/api/health",
          headers: { Host: host },
        },
        (response) => {
          response.resume();
          response.once("end", () => resolve(response.statusCode));
        },
      );
      probe.setTimeout(3000, () =>
        probe.destroy(new Error("Host validation fixture timed out")),
      );
      probe.once("error", reject);
      probe.end();
    });
  }
  assert.equal(await withHost("threebody.example.com"), 200);
  assert.equal(await withHost("evil.example"), 403);
  assert.equal(
    (
      await f.owner(
        "/channels",
        "POST",
        { name: "unauthorized origin", kind: "group", members: [] },
        undefined,
        { Origin: "https://evil.example" },
      )
    ).status,
    403,
  );
});
