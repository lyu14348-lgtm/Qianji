// Keep the channel ID in memory only. Windows receives no message text,
// user names, channel IDs, renderer-supplied URLs, icons or XML.
const channelPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createDirectAlerts({
  window,
  origin,
  Notification,
  clock = Date.now,
}) {
  const contents = window.webContents;
  const cookies = contents.session.cookies;
  const active = new Map();
  let recent = [];
  let disposed = false;

  function trustedWindow() {
    if (disposed || window.isDestroyed() || contents.isDestroyed())
      return false;
    try {
      return new URL(contents.mainFrame.url).origin === origin;
    } catch {
      return false;
    }
  }

  function dismiss(channelId) {
    if (channelId === undefined) {
      for (const id of active.keys()) dismiss(id);
      return;
    }
    const alert = active.get(channelId);
    if (!alert) return;
    active.delete(channelId);
    try {
      alert.close();
    } catch {
      // The toast may already have been removed by Windows.
    }
  }

  function notify(channelId, language) {
    if (
      typeof channelId !== "string" ||
      !channelPattern.test(channelId) ||
      !["zh-CN", "en"].includes(language) ||
      !trustedWindow() ||
      (window.isVisible() && !window.isMinimized() && window.isFocused())
    )
      return false;

    const now = clock();
    recent = recent.filter(
      (entry) => now - entry.at < 10_000 && now >= entry.at,
    );
    if (
      recent.length >= 4 ||
      recent.some((entry) => entry.id === channelId && now - entry.at < 5_000)
    )
      return false;
    recent.push({ id: channelId, at: now });

    try {
      if (!Notification.isSupported()) return false;
      const alert = new Notification(
        language === "en"
          ? {
              title: "Qianji",
              body: "You have a new direct message.",
            }
          : { title: "千机", body: "你收到了一条新私信。" },
      );
      dismiss(channelId);
      // A timed-out banner may still be clickable in Windows Action Center.
      // Retain a bounded set of targets until read, dismissed or replaced.
      if (active.size >= 32) dismiss(active.keys().next().value);
      active.set(channelId, alert);
      const forget = () => {
        if (active.get(channelId) === alert) active.delete(channelId);
      };
      alert.once("close", (event) => {
        if (event?.reason !== "timedOut") forget();
      });
      alert.once("failed", forget);
      alert.once("click", () => {
        if (active.get(channelId) !== alert || !trustedWindow()) return;
        dismiss(channelId);
        contents.send("three-body:direct-open", channelId);
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      alert.show();
      return active.get(channelId) === alert;
    } catch {
      dismiss(channelId);
      return false;
    }
  }

  function clearSession() {
    dismiss();
    recent = [];
  }
  function cookieChanged(_event, cookie) {
    if (cookie.name === "tb_session") clearSession();
  }
  cookies.on("changed", cookieChanged);
  contents.on("did-navigate", clearSession);
  contents.on("render-process-gone", clearSession);
  return {
    notify,
    dismiss,
    dispose() {
      disposed = true;
      cookies.removeListener("changed", cookieChanged);
      contents.removeListener("did-navigate", clearSession);
      contents.removeListener("render-process-gone", clearSession);
      clearSession();
    },
  };
}

module.exports = { createDirectAlerts };
