// node scripts/verify-huawei-push-key.mjs path/to/original-project-account.json
// The only outbound value is the decimal service account ID. This checks the
// published key encoding and local key pair, without issuing a JWT or a push.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  X509Certificate,
} from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_INPUT = 32768,
  MAX_DIRECTORY = 1024 * 1024;
const endpoint =
  "https://oauth-login.cloud.huawei.com/oauth2/v3/x509?client_id=";
const fail = (reason) => ({ ok: false, reason });
function check(condition) {
  if (!condition) throw new Error("Invalid key data");
}
function parse(bytes) {
  const obj = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  check(obj !== null && typeof obj === "object" && !Array.isArray(obj));
  return obj;
}
async function metadata(file) {
  check(
    typeof file === "string" &&
      file.length <= 4096 &&
      /\.json$/i.test(file) &&
      !/^[-]|^[\\/]{2}|[\x00-\x1f]/.test(file),
  );
  const path = resolve(file);
  // Exclude URL inputs, Windows device/UNC paths and alternate data streams.
  check(
    !file.replace(/^[A-Za-z]:[\\/]/, "").includes(":") &&
      !/^[\\/]{2}/.test(path),
  );
  check(!relative(path, await realpath(path)));
  const st = await lstat(path);
  check(st.isFile() && st.size > 0 && st.size <= MAX_INPUT);
  const handle = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW || 0) |
      (constants.O_NONBLOCK || 0),
  );
  try {
    const info = await handle.stat();
    check(
      info.isFile() &&
        info.dev === st.dev &&
        info.ino === st.ino &&
        info.size === st.size,
    );
    const buf = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(buf);
    check(bytesRead === info.size);
    const data = parse(buf.subarray(0, bytesRead));
    for (const k of ["project_id", "sub_account"])
      check(typeof data[k] === "string" && /^[0-9]{6,30}$/.test(data[k]));
    check(
      typeof data.key_id === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(data.key_id),
    );
    return data;
  } finally {
    await handle.close();
  }
}
function fingerprint(key) {
  check(
    key.asymmetricKeyType === "rsa" &&
      key.asymmetricKeyDetails.modulusLength >= 2048,
  );
  return createHash("sha256")
    .update(key.export({ format: "der", type: "spki" }))
    .digest("hex");
}
function decode(text) {
  const b64 = text.replaceAll("\n", "");
  check(/^[a-zA-Z0-9+/]+={0,2}$/.test(b64));
  const der = Buffer.from(b64, "base64");
  check(der.toString("base64") === b64);
  return der;
}
function localFingerprint(pem) {
  check(typeof pem === "string");
  const m =
    /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\n([A-Za-z0-9+/=\n]+)\n-----END \1-----$/.exec(
      pem.replaceAll("\r\n", "\n").trim(),
    );
  check(m);
  const type = m[1] === "PRIVATE KEY" ? "pkcs8" : "pkcs1";
  const key = createPrivateKey({ key: decode(m[2]), type, format: "der" });
  return fingerprint(createPublicKey(key));
}
function registeredKey(value) {
  check(typeof value === "string" && value.length <= 32768);
  const pem = value.replaceAll("\r\n", "\n").trim();
  const match =
    /^-----BEGIN CERTIFICATE-----\n([\s\S]+)\n-----END CERTIFICATE-----$/.exec(
      pem,
    );
  check(match);
  const inside = match[1].trim();
  const nested =
    /^-----BEGIN PUBLIC KEY-----\n([\s\S]+)\n-----END PUBLIC KEY-----$/.exec(
      inside,
    );
  const der = decode(nested ? nested[1] : inside);
  if (!nested) {
    let cert;
    try {
      cert = new X509Certificate(der);
    } catch {
      // The Huawei directory may put a bare SPKI under the certificate label.
    }
    if (cert) {
      check(cert.raw.equals(der));
      return { format: "x509", publicSpkiSha256: fingerprint(cert.publicKey) };
    }
  }
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  check(key.export({ format: "der", type: "spki" }).equals(der));
  return {
    format: nested ? "nested-public-key" : "spki-in-certificate",
    publicSpkiSha256: fingerprint(key),
  };
}
async function directory(account, request) {
  const url = endpoint + account;
  const response = await request(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(10000),
  });
  check(
    response.status === 200 &&
      !response.redirected &&
      (!response.url || response.url === url),
  );
  check(Number(response.headers.get("content-length") || 0) <= MAX_DIRECTORY);
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    check(size <= MAX_DIRECTORY);
    parts.push(part);
  }
  return parse(Buffer.concat(parts));
}
export async function verifyHuaweiPushKey(file, request = fetch) {
  let account,
    local = null,
    keys;
  try {
    account = await metadata(file);
  } catch {
    return fail("invalid-metadata");
  }
  // Huawei leaves this field empty when the public key was supplied manually.
  if (Object.hasOwn(account, "private_key") && account.private_key !== "") {
    try {
      local = localFingerprint(account.private_key);
    } catch {
      return fail("invalid-private-key");
    }
  }
  try {
    keys = await directory(account.sub_account, request);
  } catch {
    return fail("lookup-failed");
  }
  if (!Object.hasOwn(keys, account.key_id)) return fail("key-not-found");
  try {
    const key = registeredKey(keys[account.key_id]);
    const privateKeyMatch =
      local === null ? null : local === key.publicSpkiSha256;
    // Report the inner public fingerprint for diagnosis, but never accept the
    // double wrapper, even if the local private key matches that inner SPKI.
    const reason =
      key.format === "nested-public-key"
        ? "invalid-nested-pem"
        : privateKeyMatch === false
          ? "private-key-mismatch"
          : null;
    return { ok: reason === null, reason, ...key, privateKeyMatch };
  } catch {
    return fail("invalid-published-key");
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result =
    process.argv.length === 3
      ? await verifyHuaweiPushKey(process.argv[2])
      : fail("expected-one-json-file");
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
