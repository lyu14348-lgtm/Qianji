import { api, storage } from "./api";
import { version } from "../package.json";
export async function registerClientDevice() {
  let id = storage.get<string | null>("tb:client-installation", null);
  if (!id) {
    id = crypto.randomUUID();
    storage.put("tb:client-installation", id);
  }
  const desktop = await window.threeBodyDesktop?.device();
  const ua = navigator.userAgent,
    mobile = /Mobile|Android|iPhone|Harmony/i.test(ua);
  const platform = import.meta.env.MODE === "android" ? "Android" : /Harmony/i.test(ua)
    ? "HarmonyOS browser"
    : /Windows/i.test(ua)
      ? "Windows browser"
      : /Macintosh/i.test(ua)
        ? "macOS browser"
        : mobile
          ? "Mobile browser"
          : "Web browser";
  return api("/client-devices", "POST", {
    id: desktop?.id || id,
    name: desktop?.name || platform,
    clientVersion: desktop ? desktop.clientVersion : version,
    platform: desktop?.platform || platform,
    kind: desktop ? "desktop" : mobile || platform === "Android" ? "mobile" : "browser",
  });
}
