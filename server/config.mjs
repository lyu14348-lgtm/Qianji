import { isIP } from "node:net";

export function isPrivateHost(host) {
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split(".").map(Number);
  return (
    a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
  );
}
export function readServerConfig(env = process.env) {
  const port = Number(env.TB_PORT || 4318);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("TB_PORT must be between 1024 and 65535");
  const host = env.TB_BIND_HOST || "127.0.0.1";
  if (
    !["127.0.0.1", "localhost", "0.0.0.0"].includes(host) &&
    !isPrivateHost(host)
  )
    throw new Error(
      "TB_BIND_HOST must be loopback, a private IPv4 address, or 0.0.0.0",
    );
  const publicOrigin = env.TB_PUBLIC_ORIGIN;
  if (publicOrigin) {
    const parsed = new URL(publicOrigin);
    const local = ["127.0.0.1", "localhost"].includes(parsed.hostname);
    const lan =
      env.TB_ALLOW_LAN_HTTP === "true" && isPrivateHost(parsed.hostname);
    if (
      parsed.origin !== publicOrigin ||
      parsed.username ||
      parsed.password ||
      (parsed.protocol !== "https:" &&
        !(parsed.protocol === "http:" && (local || lan)))
    ) {
      throw new Error(
        "TB_PUBLIC_ORIGIN must be an HTTPS origin, loopback origin, or explicitly enabled private LAN HTTP origin",
      );
    }
  }
  if (!["127.0.0.1", "localhost"].includes(host) && !publicOrigin)
    throw new Error("A non-loopback binding requires TB_PUBLIC_ORIGIN");
  const maxConcurrent = Number(env.TB_MAX_CONCURRENT || 3);
  if (
    !Number.isInteger(maxConcurrent) ||
    maxConcurrent < 1 ||
    maxConcurrent > 3
  )
    throw new Error(
      "TB_MAX_CONCURRENT must be between 1 and 3 for this preview",
    );
  return {
    port,
    host,
    publicOrigin,
    maxConcurrent,
    origins: publicOrigin
      ? [publicOrigin]
      : [
          "http://127.0.0.1:4173",
          "http://localhost:4173",
          `http://127.0.0.1:${port}`,
        ],
  };
}
