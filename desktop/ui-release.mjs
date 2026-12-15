// The coordinator publishes its web bundle and /api/health version together.
// Never take a download URL or executable from this response.
export async function newerInterface(origin, current, request = fetch) {
  const valid = (s) =>
    typeof s === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(s);
  if (!valid(current)) return null;
  try {
    const response = await request(origin + "/api/health", {
      signal: AbortSignal.timeout(3500),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    if (!response.ok) return null;
    const { ok, mode, version } = await response.json();
    if (ok !== true || mode !== "server" || !valid(version)) return null;
    const base = current.split(".").map(Number);
    const next = version.split(".").map(Number);
    const changed = next.findIndex((n, i) => n !== base[i]);
    return changed >= 0 && next[changed] > base[changed] ? version : null;
  } catch {
    return null;
  }
}
