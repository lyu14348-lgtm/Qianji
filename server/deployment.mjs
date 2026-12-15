import { open, realpath } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { readServerConfig } from "./config.mjs";

export function matchesSetupToken(expected, value) {
  if (!expected || typeof value !== "string" || value.length > 256)
    return false;
  const hash = (s) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(expected), hash(value));
}

// Read configuration only; this never contacts SMTP, a model or a cloud service.
export async function readDeploymentConfig(env = process.env) {
  if (env.TB_MODE && !["local", "server"].includes(env.TB_MODE))
    throw new Error("TB_MODE must be local or server");
  const config = readServerConfig(env);
  if (env.TB_MODE !== "server") return { ...config, setupToken: undefined };
  if (
    !config.publicOrigin?.startsWith("https://") ||
    !["127.0.0.1", "localhost"].includes(config.host)
  )
    throw new Error(
      "Server mode requires an HTTPS public origin and a loopback HTTP listener behind a TLS proxy",
    );
  for (const key of [
    "TB_SMTP_HOST",
    "TB_SMTP_FROM",
    "TB_SMTP_USER",
    "TB_SMTP_PASSWORD",
  ])
    if (typeof env[key] !== "string" || !env[key].trim())
      throw new Error("Server mode requires complete SMTP configuration");
  const file = env.TB_SETUP_TOKEN_FILE;
  if (
    typeof file !== "string" ||
    !isAbsolute(file) ||
    (await realpath(file)) !== resolve(file)
  )
    throw new Error(
      "Server mode requires a canonical absolute TB_SETUP_TOKEN_FILE",
    );
  const handle = await open(file, "r");
  let setupToken;
  try {
    const before = await handle.stat();
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.size > 128 ||
      (process.platform !== "win32" && (before.mode & 0o077) !== 0)
    )
      throw new Error("Setup token file must be a private regular file");
    setupToken = (await handle.readFile("utf8")).trim();
    const after = await handle.stat();
    if (
      !/^[A-Za-z0-9_-]{43,86}$/.test(setupToken) ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    )
      throw new Error("Setup token file is invalid or changed while reading");
  } finally {
    await handle.close();
  }
  return { ...config, setupToken };
}
