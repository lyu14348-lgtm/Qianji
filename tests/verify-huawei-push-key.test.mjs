import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyHuaweiPushKey } from "../scripts/verify-huawei-push-key.mjs";

const original = {
  project_id: "123456789012345678",
  sub_account: "987654321",
  key_id: "offline-id-0001",
};
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const private_key = pair.privateKey.export({ format: "pem", type: "pkcs8" });
const spki = pair.publicKey.export({ format: "der", type: "spki" });
const digest = (data) => createHash("sha256").update(data).digest("hex");
const envelope = (text) =>
  "-----BEGIN CERTIFICATE-----\n" + text + "\n-----END CERTIFICATE-----\n";
const bare = envelope(spki.toString("base64"));
const nested = envelope(
  pair.publicKey.export({ format: "pem", type: "spki" }).trim(),
);
const mock = (value) => async () => Response.json({ [original.key_id]: value });
async function fixture(t, data = original) {
  const dir = await mkdtemp(join(tmpdir(), "tb-public-key-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "offline-project.json");
  await writeFile(
    file,
    typeof data === "string" ? data : JSON.stringify(data),
    { mode: 0o600 },
  );
  return file;
}
test("bare DER SPKI under CERTIFICATE matches a private key and only the decimal sub-account leaves the machine", async (t) => {
  const file = await fixture(t, {
    ...original,
    private_key,
    client_cert_uri: "https://invalid.example/other",
    token_uri: "file:///never",
    auth_uri: "https://invalid.example/",
  });
  const calls = [];
  const result = await verifyHuaweiPushKey(file, async (url, options) => {
    calls.push([url, options]);
    return Response.json({
      irrelevant: "bad",
      [original.key_id]: bare.replaceAll("\n", "\r\n"),
    });
  });
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(
    url,
    "https://oauth-login.cloud.huawei.com/oauth2/v3/x509?client_id=987654321",
  );
  assert.deepEqual(options, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "error",
    credentials: "omit",
    signal: options.signal,
  });
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(result, {
    ok: true,
    reason: null,
    format: "spki-in-certificate",
    publicSpkiSha256: digest(spki),
    privateKeyMatch: true,
  });
});
test("a manually supplied public key leaves an empty private_key and still requires valid registration", async (t) => {
  const file = await fixture(t, { ...original, private_key: "" });
  assert.deepEqual(await verifyHuaweiPushKey(file, mock(bare)), {
    ok: true,
    reason: null,
    format: "spki-in-certificate",
    publicSpkiSha256: digest(spki),
    privateKeyMatch: null,
  });
  assert.deepEqual(await verifyHuaweiPushKey(file, mock(nested)), {
    ok: false,
    reason: "invalid-nested-pem",
    format: "nested-public-key",
    publicSpkiSha256: digest(spki),
    privateKeyMatch: null,
  });
});
test("nested PUBLIC KEY tags are an error even when the inner key is the right one", async (t) => {
  const file = await fixture(t, { ...original, private_key });
  const result = await verifyHuaweiPushKey(file, mock(nested));
  assert.deepEqual(result, {
    ok: false,
    reason: "invalid-nested-pem",
    format: "nested-public-key",
    publicSpkiSha256: digest(spki),
    privateKeyMatch: true,
  });
});
test("an ordinary X.509 certificate exposes just the public SPKI digest, including on key mismatch", async (t) => {
  // Node's built-in public roots are static and require no network or system key store.
  const cert = rootCertificates
    .map((pem) => new X509Certificate(pem))
    .find(
      (c) =>
        c.publicKey.asymmetricKeyType === "rsa" &&
        c.publicKey.asymmetricKeyDetails.modulusLength >= 2048,
    );
  const expected = digest(
    cert.publicKey.export({ type: "spki", format: "der" }),
  );
  const first = await verifyHuaweiPushKey(
    await fixture(t),
    mock(cert.toString()),
  );
  assert.deepEqual(first, {
    ok: true,
    reason: null,
    format: "x509",
    publicSpkiSha256: expected,
    privateKeyMatch: null,
  });
  const second = await verifyHuaweiPushKey(
    await fixture(t, { ...original, private_key }),
    mock(cert.toString()),
  );
  assert.deepEqual(second, {
    ok: false,
    reason: "private-key-mismatch",
    format: "x509",
    publicSpkiSha256: expected,
    privateKeyMatch: false,
  });
});
test("unknown or unframed public keys and trailing DER bytes are rejected", async (t) => {
  const file = await fixture(t);
  const ec = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  }).publicKey.export({ type: "spki", format: "der" });
  for (const bad of [
    false,
    {},
    null,
    "",
    bare + bare,
    spki.toString("base64"),
    pair.publicKey.export({ type: "spki", format: "pem" }),
    envelope("not-a-key"),
    envelope(ec.toString("base64")),
    envelope(Buffer.concat([spki, Buffer.from([0])]).toString("base64")),
    "Z".repeat(33000),
  ]) {
    assert.deepEqual(await verifyHuaweiPushKey(file, mock(bad)), {
      ok: false,
      reason: "invalid-published-key",
    });
  }
});
test("wrong key IDs, redirect, oversized responses, timeouts and provider errors fail without leaking data", async (t) => {
  const file = await fixture(t, { ...original, private_key });
  assert.deepEqual(
    await verifyHuaweiPushKey(file, async () =>
      Response.json({ another: bare }),
    ),
    { ok: false, reason: "key-not-found" },
  );
  for (const response of [
    () => Response.redirect("https://invalid.example/"),
    () => new Response("bad", { status: 503 }),
    () => new Response("not JSON"),
    () => Response.json([]),
    () => Response.json({}, { headers: { "content-length": String(2 ** 21) } }),
    () => Response.json({ example: "z".repeat(2 ** 20) }),
    () => {
      throw new Error(private_key + file);
    },
    () => {
      throw new DOMException("offline", "TimeoutError");
    },
  ]) {
    assert.deepEqual(await verifyHuaweiPushKey(file, response), {
      ok: false,
      reason: "lookup-failed",
    });
  }
});
test("only bounded local project account JSON can initiate a lookup", async (t) => {
  let calls = 0;
  const request = () => {
    calls++;
    throw Error("unexpected lookup");
  };
  for (const input of [
    "invalid-json",
    " ".repeat(33000),
    {},
    [],
    { ...original, project_id: undefined },
    { ...original, project_id: Number(original.project_id) },
    { ...original, sub_account: "1&token=bad" },
    { ...original, sub_account: "987654321#x" },
    { ...original, sub_account: 123456789 },
    { ...original, key_id: "__proto__" },
    { ...original, key_id: "a/b" },
  ]) {
    const file = await fixture(t, input);
    assert.deepEqual(await verifyHuaweiPushKey(file, request), {
      ok: false,
      reason: "invalid-metadata",
    });
  }
  for (const file of [
    "https://invalid.example/file.json",
    "file:///etc/example.json",
    "\\\\example\\share\\metadata.json",
    "//network/folder/a.json",
    undefined,
    "-",
    "file.txt",
  ]) {
    assert.deepEqual(await verifyHuaweiPushKey(file, request), {
      ok: false,
      reason: "invalid-metadata",
    });
  }
  for (const value of [
    null,
    " ",
    "\t\r\n",
    false,
    0,
    bare,
    private_key + private_key,
  ]) {
    assert.deepEqual(
      await verifyHuaweiPushKey(
        await fixture(t, { ...original, private_key: value }),
        request,
      ),
      { ok: false, reason: "invalid-private-key" },
    );
  }
  assert.equal(calls, 0);
});
test("CLI reports fixed JSON only, including argument or local parse failures", async (t) => {
  const file = await fixture(t, {
    ...original,
    private_key: "offline-invalid",
  });
  const script = fileURLToPath(
    new URL("../scripts/verify-huawei-push-key.mjs", import.meta.url),
  );
  for (const args of [[], [file], [file, "extra"]]) {
    const res = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    assert.equal(res.status, 1);
    assert.equal(res.stderr, "");
    assert.deepEqual(JSON.parse(res.stdout), {
      ok: false,
      reason:
        args.length === 1 ? "invalid-private-key" : "expected-one-json-file",
    });
  }
});
