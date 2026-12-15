import { createHash, createHmac } from "node:crypto";
import { request } from "node:https";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const mac = (key, value) => createHmac("sha256", key).update(value).digest();
const encode = (value) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
const requireValue = (value, code) => {
  if (!value) throw new Error(code);
};
export function normalizeCloudBackup(value) {
  const url = new URL(value.endpoint);
  requireValue(
    url.protocol === "https:" &&
      url.origin === value.endpoint &&
      !url.username &&
      !url.password &&
      !isIP(url.hostname) &&
      url.hostname !== "localhost" &&
      url.hostname.includes("."),
    "BACKUP_CLOUD_ENDPOINT_INVALID",
  );
  requireValue(
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value.bucket) &&
      !value.bucket.includes("..") &&
      /^[a-z0-9-]{1,60}$/.test(value.region),
    "BACKUP_CLOUD_BUCKET_INVALID",
  );
  requireValue(
    /^[A-Za-z0-9_-]{1,60}$/.test(value.prefix || "") &&
      typeof value.accessKeyId === "string" &&
      /^[A-Za-z0-9]{8,128}$/.test(value.accessKeyId) &&
      typeof value.secretAccessKey === "string" &&
      value.secretAccessKey.length >= 16 &&
      value.secretAccessKey.length <= 256,
    "BACKUP_CLOUD_CREDENTIALS_INVALID",
  );
  requireValue(
    !value.sessionToken ||
      (typeof value.sessionToken === "string" &&
        value.sessionToken.length <= 4096 &&
        !/[\r\n]/.test(value.sessionToken)),
    "BACKUP_CLOUD_CREDENTIALS_INVALID",
  );
  return {
    endpoint: url.origin,
    bucket: value.bucket,
    region: value.region,
    prefix: value.prefix,
    accessKeyId: value.accessKeyId,
    secretAccessKey: value.secretAccessKey,
    ...(value.sessionToken ? { sessionToken: value.sessionToken } : {}),
  };
}
export function signBackupObject(
  config,
  { method, key, sha256, bytes = 0, clock = Date.now },
) {
  config = normalizeCloudBackup(config);
  requireValue(
    ["PUT", "GET", "DELETE"].includes(method) &&
      /^[a-zA-Z0-9_/-]+\.tbbackup$/.test(key) &&
      !key.includes("..") &&
      /^[a-f0-9]{64}$/.test(sha256),
    "BACKUP_CLOUD_REQUEST_INVALID",
  );
  const url = new URL(config.endpoint),
    path = "/" + [config.bucket, ...key.split("/")].map(encode).join("/"),
    date = new Date(clock()).toISOString().replace(/[:-]|\.\d{3}/g, ""),
    day = date.slice(0, 8);
  const headers = {
    host: url.host,
    "x-amz-content-sha256": sha256,
    "x-amz-date": date,
    ...(config.sessionToken
      ? { "x-amz-security-token": config.sessionToken }
      : {}),
  };
  if (method === "PUT") headers["if-none-match"] = "*";
  const names = Object.keys(headers).sort(),
    signed = names.join(";"),
    canonical = names
      .map((name) => name + ":" + headers[name].trim() + "\n")
      .join("");
  const scope = day + "/" + config.region + "/s3/aws4_request",
    request = [method, path, "", canonical, signed, sha256].join("\n"),
    stringToSign = ["AWS4-HMAC-SHA256", date, scope, sha(request)].join("\n");
  const signature = createHmac(
    "sha256",
    mac(
      mac(mac(mac("AWS4" + config.secretAccessKey, day), config.region), "s3"),
      "aws4_request",
    ),
  )
    .update(stringToSign)
    .digest("hex");
  return {
    url: config.endpoint + path,
    method,
    headers: {
      ...headers,
      authorization:
        "AWS4-HMAC-SHA256 Credential=" +
        config.accessKeyId +
        "/" +
        scope +
        ", SignedHeaders=" +
        signed +
        ", Signature=" +
        signature,
      ...(method === "PUT"
        ? {
            "content-length": String(bytes),
            "content-type": "application/octet-stream",
          }
        : {}),
    },
    canonicalRequest: request,
    signature,
  };
}
function publicAddress(address) {
  const version = isIP(address),
    denied = new BlockList();
  if (version === 4) {
    for (const [network, prefix] of [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["224.0.0.0", 3],
    ])
      denied.addSubnet(network, prefix, "ipv4");
    return !denied.check(address, "ipv4");
  }
  if (version === 6) {
    const global = new BlockList();
    global.addSubnet("2000::", 3, "ipv6");
    denied.addSubnet("2001:db8::", 32, "ipv6");
    return global.check(address, "ipv6") && !denied.check(address, "ipv6");
  }
  return false;
}
async function cloudTransport({ url, method, headers, body, signal }) {
  const parsed = new URL(url),
    records = await lookup(parsed.hostname, { all: true });
  requireValue(
    records.length > 0 && records.every((r) => publicAddress(r.address)),
    "BACKUP_CLOUD_NONPUBLIC_ADDRESS",
  );
  const selected = records.find((r) => r.family === 4) || records[0];
  requireValue(selected, "BACKUP_CLOUD_PUBLIC_ADDRESS_REQUIRED");
  return new Promise((resolve, reject) => {
    const req = request(
      parsed,
      {
        method,
        headers,
        signal,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        lookup: (_hostname, options, callback) => {
          if (options.all)
            callback(null, [
              { address: selected.address, family: selected.family },
            ]);
          else callback(null, selected.address, selected.family);
        },
      },
      (res) =>
        resolve({ status: res.statusCode, headers: res.headers, body: res }),
    );
    req.on("error", reject);
    req.setTimeout(120000, () =>
      req.destroy(new Error("BACKUP_CLOUD_TIMEOUT")),
    );
    if (body) pipeline(body, req, { signal }).catch(reject);
    else req.end();
  });
}
async function discard(response) {
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) {
      response.body.destroy?.();
      break;
    }
  }
}
export function createCloudBackup(
  config,
  { transport = cloudTransport, clock = Date.now } = {},
) {
  config = normalizeCloudBackup(config);
  return {
    async putAndVerify(artifact, { signal, extraCostAllowed = false } = {}) {
      requireValue(
        extraCostAllowed === true,
        "BACKUP_CLOUD_COST_NOT_AUTHORIZED",
      );
      requireValue(
        artifact.bytes <= 5 * 1024 ** 3,
        "BACKUP_CLOUD_SINGLE_OBJECT_LIMIT",
      );
      const key = config.prefix + "/" + artifact.id + ".tbbackup",
        put = signBackupObject(config, {
          method: "PUT",
          key,
          sha256: artifact.sha256,
          bytes: artifact.bytes,
          clock,
        });
      const uploaded = await transport({
        ...put,
        body: createReadStream(artifact.path),
        signal,
      });
      await discard(uploaded);
      requireValue(
        (uploaded.status >= 200 && uploaded.status < 300) ||
          uploaded.status === 412,
        "BACKUP_CLOUD_UPLOAD_FAILED",
      );
      const get = signBackupObject(config, {
          method: "GET",
          key,
          sha256: sha(""),
          clock,
        }),
        download = await transport({ ...get, signal });
      if (download.status !== 200) {
        await discard(download);
        throw new Error("BACKUP_CLOUD_VERIFY_FAILED");
      }
      let bytes = 0;
      const digest = createHash("sha256");
      for await (const chunk of download.body) {
        signal?.throwIfAborted();
        bytes += chunk.length;
        if (bytes > artifact.bytes) {
          download.body.destroy?.();
          throw new Error("BACKUP_CLOUD_VERIFY_FAILED");
        }
        digest.update(chunk);
      }
      requireValue(
        bytes === artifact.bytes && digest.digest("hex") === artifact.sha256,
        "BACKUP_CLOUD_VERIFY_FAILED",
      );
      return {
        target: "cloud",
        objectKey: key,
        sha256: artifact.sha256,
        bytes,
        verified: true,
      };
    },
    async remove(id, { signal, extraCostAllowed = false } = {}) {
      requireValue(
        extraCostAllowed === true && /^[a-f0-9-]{36}$/.test(id),
        "BACKUP_CLOUD_COST_NOT_AUTHORIZED",
      );
      const key = config.prefix + "/" + id + ".tbbackup",
        signed = signBackupObject(config, {
          method: "DELETE",
          key,
          sha256: sha(""),
          clock,
        });
      const response = await transport({ ...signed, signal });
      await discard(response);
      requireValue(
        [200, 204, 404].includes(response.status),
        "BACKUP_CLOUD_DELETE_FAILED",
      );
      return { removed: true };
    },
  };
}
