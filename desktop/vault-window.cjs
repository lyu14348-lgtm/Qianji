const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");

// Local entry and remote sign-in use separate sandbox processes. No IPC on
// the main renderer returns credentials. Each window gets its own handlers.
function createVaultWindows({
  BrowserWindow,
  parent,
  powerMonitor,
  stopSharing,
}) {
  const active = new Set();
  const closeAll = () => {
    for (const w of [...active]) if (!w.isDestroyed()) w.destroy();
  };
  powerMonitor.on("lock-screen", closeAll);
  powerMonitor.on("suspend", closeAll);
  parent.once("closed", closeAll);
  function spawn(local, title) {
    stopSharing();
    const w = new BrowserWindow({
      parent,
      modal: local,
      title,
      show: false,
      autoHideMenuBar: true,
      width: local ? 482 : 970,
      height: local ? 622 : 760,
      minWidth: 400,
      minHeight: 520,
      maximizable: !local,
      fullscreenable: false,
      backgroundColor: "#f6f8fc",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        devTools: false,
        spellcheck: false,
        webviewTag: false,
        partition: "vault-" + randomUUID(),
        preload: join(
          __dirname,
          local ? "vault-editor-preload.cjs" : "vault-fill-preload.cjs",
        ),
      },
    });
    active.add(w);
    w.setContentProtection(true);
    w.removeMenu();
    const wc = w.webContents;
    const ses = wc.session;
    ses.setPermissionRequestHandler((_c, _p, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-attach-webview", (e) => e.preventDefault());
    wc.on("page-title-updated", (e) => e.preventDefault());
    wc.on("render-process-gone", () => {
      if (!w.isDestroyed()) w.destroy();
    });
    w.on("page-title-updated", (e) => e.preventDefault());
    w.on("closed", () => {
      active.delete(w);
      void ses.clearStorageData().catch(() => {});
    });
    return w;
  }
  const trusted = (wc, event, url) =>
    !wc.isDestroyed() &&
    event.sender === wc &&
    event.senderFrame &&
    event.senderFrame === wc.mainFrame &&
    event.senderFrame.url === url;
  function editor(config) {
    if (parent.isDestroyed() || !parent.isFocused() || active.size) return null;
    const w = spawn(
      true,
      config.en ? "Qianji · Save a login" : "千机 · 本机账号保险箱",
    );
    const file = join(__dirname, "vault-editor.html");
    const url = pathToFileURL(file).href,
      wc = w.webContents;
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.ipc.handle("vault:display", (e) =>
      trusted(wc, e, url) ? config : null,
    );
    return new Promise((resolve) => {
      let settled = false;
      const finish = (data) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(data);
        if (!w.isDestroyed()) w.destroy();
      };
      const timeout = setTimeout(() => finish(null), 180000);
      w.once("closed", () => finish(null));
      wc.ipc.on("vault:save", (e, data) => {
        if (trusted(wc, e, url)) finish(data);
      });
      w.loadFile(file)
        .then(() => {
          if (!w.isDestroyed()) w.show();
        })
        .catch(() => finish(null));
    });
  }
  function fill({ site, path, en, claim, stillAllowed }) {
    if (active.size || parent.isDestroyed()) return false;
    const url = site + path;
    const w = spawn(
      false,
      (en ? "Qianji · Sign in · " : "千机 · 登录 · ") + site,
    );
    const wc = w.webContents;
    for (const event of ["will-navigate", "will-redirect"])
      wc.on(event, (e, target) => {
        try {
          const u = new URL(target);
          if (u.origin === site && !u.username && !u.password) return;
        } catch {}
        e.preventDefault();
      });
    return new Promise((resolve) => {
      let used = false,
        sent = false,
        settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(ok);
        if (!ok && !w.isDestroyed()) w.destroy();
        if (ok) {
          const expire = setTimeout(() => {
            if (!w.isDestroyed()) w.destroy();
          }, 300000);
          let checking = false;
          const watch = setInterval(async () => {
            if (checking || w.isDestroyed()) return;
            checking = true;
            try {
              if (!(await stillAllowed()) && !w.isDestroyed()) w.destroy();
            } catch {
              if (!w.isDestroyed()) w.destroy();
            } finally {
              checking = false;
            }
          }, 5000);
          w.once("closed", () => {
            clearTimeout(expire);
            clearInterval(watch);
          });
        }
      };
      const timeout = setTimeout(() => finish(false), 24000);
      w.once("closed", () => finish(false));
      wc.ipc.handle("vault:target", (e) =>
        trusted(wc, e, url) && !used ? { site, url } : null,
      );
      wc.ipc.handle("vault:claim", async (e) => {
        if (used || settled || !trusted(wc, e, url)) return null;
        used = true;
        const value = await claim().catch(() => null);
        if (!value || settled || !trusted(wc, e, url)) return null;
        sent = true;
        return value;
      });
      wc.ipc.on("vault:receipt", async (e, ok) => {
        if (settled || !trusted(wc, e, url)) return;
        if (!sent || ok !== true || !stillAllowed) return finish(false);
        try {
          const allowed = await stillAllowed();
          if (!settled) finish(allowed === true && trusted(wc, e, url));
        } catch {
          finish(false);
        }
      });
      w.show();
      w.loadURL(url).catch(() => finish(false));
    });
  }
  return { editor, fill, blocked: () => active.size > 0, closeAll };
}
module.exports = { createVaultWindows };
