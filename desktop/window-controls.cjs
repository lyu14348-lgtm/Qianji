const { coordinatorOrigin } = require("./url-policy.cjs");
const { createDirectAlerts } = require("./direct-alerts.cjs");
function installWindowControls({
  ipcMain,
  window,
  origin,
  device,
  providers,
  chat,
  computer,
  nativeSessions,
  accountVault,
  deskShare,
  notificationClass,
  updateBadge,
  connection = { read: () => null, save: () => {} },
  residency = { get: () => false, set: () => {} },
}) {
  function authorize(event) {
    if (
      event.sender !== window.webContents ||
      !event.senderFrame ||
      event.senderFrame !== window.webContents.mainFrame ||
      new URL(event.senderFrame.url).origin !== origin
    )
      throw new Error("Untrusted desktop caller");
  }
  const alerts = notificationClass
    ? createDirectAlerts({ window, origin, Notification: notificationClass })
    : null;
  const privateAction = (fn) => {
    if (deskShare?.protect) return deskShare.protect(fn);
    deskShare?.stop();
    return fn();
  };
  ipcMain.handle("three-body:unread", (event, count) => {
    authorize(event);
    if (!Number.isSafeInteger(count) || count < 0) throw Error("Invalid unread count");
    updateBadge?.(count);
  });
  ipcMain.handle("three-body:direct-alert", (event, channelId, language) => {
    authorize(event);
    return alerts?.notify(channelId, language) ?? false;
  });
  ipcMain.handle("three-body:direct-dismiss", (event, channelId) => {
    authorize(event);
    alerts?.dismiss(channelId);
  });
  ipcMain.handle("three-body:window", (event, action) => {
    authorize(event);
    if (
      ![
        "minimize",
        "maximize",
        "pin",
        "hide",
        "close",
        "state",
        "resident",
      ].includes(action)
    )
      throw new Error("Unknown window action");
    if (action === "minimize") window.minimize();
    if (action === "maximize")
      window.isMaximized() ? window.unmaximize() : window.maximize();
    if (action === "pin") window.setAlwaysOnTop(!window.isAlwaysOnTop());
    if (action === "hide") window.hide();
    if (action === "resident") residency.set(!residency.get());
    const result = {
      maximized: window.isMaximized(),
      pinned: window.isAlwaysOnTop(),
      resident: residency.get(),
    };
    if (action === "close") window.close();
    return result;
  });
  if (providers)
    ipcMain.handle("three-body:providers", async (event) => {
      authorize(event);
      return providers.inspect();
    });
  if (deskShare)
    ipcMain.handle("three-body:desk-share", async (event, action, input) => {
      authorize(event);
      return deskShare(action, input);
    });
  if (accountVault)
    ipcMain.handle("three-body:account-vault", async (event, action, input) => {
      authorize(event);
      return privateAction(() => accountVault(action, input));
    });
  if (nativeSessions)
    ipcMain.handle("three-body:work-thread", async (event, action, input) => {
      authorize(event);
      return privateAction(() => {
        if (action === "list") return nativeSessions.list(input);
        if (action === "bind") return nativeSessions.bind(input);
        if (action === "unlink") return nativeSessions.unlink(input);
        throw Error("Unknown session action");
      });
    });
  if (chat)
    ipcMain.handle("three-body:chat", async (event, job) => {
      authorize(event);
      return chat(job);
    });
  if (computer)
    ipcMain.handle("three-body:pick-directory", async (event, channelId) => {
      authorize(event);
      if (typeof channelId !== "string" || channelId.length > 100)
        throw Error("Invalid project");
      return privateAction(() => computer.pick(channelId));
    });
  ipcMain.handle("three-body:device", (event) => {
    authorize(event);
    return device;
  });
  ipcMain.handle("three-body:connection", (event, value) => {
    authorize(event);
    if (value === undefined) return { url: connection.read() };
    if (typeof value !== "string" || value.length > 2048)
      throw new Error("Invalid connection");
    const url = value.trim() ? coordinatorOrigin(value.trim()) : null;
    connection.save(url);
    return { saved: true, restartRequired: true };
  });
  window.once("closed", () => {
    alerts?.dispose();
    for (const name of [
      "unread",
      "direct-alert",
      "direct-dismiss",
      "window",
      "device",
      "connection",
      "providers",
      "chat",
      "pick-directory",
      "account-vault",
      "desk-share",
      "work-thread",
    ])
      ipcMain.removeHandler("three-body:" + name);
  });
}
module.exports = { installWindowControls };
