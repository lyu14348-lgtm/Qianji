import { api, getApiUser } from "./api";
import { registerClientDevice } from "./client-device";
let pending: Promise<void> | null = null;
export async function syncLocalProviders() {
  const desktop = window.threeBodyDesktop;
  if (!desktop?.inspectProviders) return;
  if (pending) return pending;
  const owner = getApiUser();
  if (!owner) return;
  pending = (async () => {
    await registerClientDevice();
    const result = await desktop.inspectProviders();
    if (getApiUser() !== owner) return;
    await api("/agent-profiles/desktop-sync", "POST", {
      ...result,
      chatProtocol: desktop.chat ? 1 : 0,
    });
  })();
  try {
    await pending;
  } finally {
    pending = null;
  }
}
