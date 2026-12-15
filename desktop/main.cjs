const {
  app,
  BrowserWindow,
  screen,
  desktopCapturer,
  globalShortcut,
  powerMonitor,
  session,
  utilityProcess,
  dialog,
  shell,
  safeStorage,
  ipcMain,
  Tray,
  nativeImage,
  Menu,
  Notification,
} = require("electron");
const { resolve, join } = require("node:path");
const { coordinatorOrigin, officialLogin } = require("./url-policy.cjs");
const { installWindowControls } = require("./window-controls.cjs");
const { desktopBadges, shouldReveal } = require("./badges.cjs");
const { createAccountVault } = require("./account-vault.cjs");
const { createDeskShare } = require("./desk-share.cjs");
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const root = resolve(__dirname, "..");
const testing = process.env.TB_DESKTOP_TEST === "1";
const windowsAlerts = process.platform === "win32" && !testing;
if (windowsAlerts) {
  // Keep both identifiers in sync with the shortcuts in installer.iss.
  app.setAppUserModelId("Qianji.Community");
  app.setToastActivatorCLSID("{73F5A872-0663-4ADF-A1E1-80C1E18906BB}");
}
// Community builds use a separate Windows profile, including cookies.
if (testing || (app.isPackaged && process.platform === "win32")) {
  if (testing && !process.env.TB_DESKTOP_DATA_DIR)
    throw new Error("Test profile required");
  const profile = testing
    ? resolve(process.env.TB_DESKTOP_DATA_DIR)
    : join(app.getPath("appData"), "Qianji Community");
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
}
let coordinator;
let quitting = false;
let tray;
const {
  startupConnection,
  DEFAULT_SERVER: defaultServer,
} = require("./connection-policy.cjs");
async function startCoordinator() {
  if (process.env.TB_DESKTOP_URL)
    return coordinatorOrigin(process.env.TB_DESKTOP_URL);
  if (process.env.TB_DESKTOP_LOCAL !== "1") {
    try {
      const saved = JSON.parse(
        readFileSync(join(app.getPath("userData"), "connection.json"), "utf8"),
      );
      const target = startupConnection(saved.url);
      if (target.url) return coordinatorOrigin(target.url);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  coordinator = utilityProcess.fork(join(__dirname, "coordinator.mjs"), [], {
    cwd: root,
    stdio: "pipe",
    serviceName: "Qianji Coordinator",
    env: {
      ...process.env,
      TB_DESKTOP_STORE: join(app.getPath("userData"), "platform"),
    },
  });
  // Never forward raw vendor/server diagnostics into the renderer or chat.
  coordinator.stdout?.resume();
  coordinator.stderr?.resume();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Coordinator startup timed out")),
      15000,
    );
    coordinator.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Coordinator exited"));
      if (!quitting) app.quit();
    });
    coordinator.once("message", (message) => {
      clearTimeout(timer);
      if (message?.kind !== "ready")
        return reject(new Error("Invalid startup response"));
      try {
        resolve(coordinatorOrigin(message.origin));
      } catch (e) {
        reject(e);
      }
    });
  });
}
// Do this once, before taking the instance lock or opening any accounts.
const explicitOpen = process.argv.length === 2 && process.argv[1] === "--open-qianji";
function reopenNormally() {
  if (!windowsAlerts || !app.isPackaged || (process.argv.length !== 1 && !explicitOpen)) return false;
  try {
    const result = require("node:child_process").spawnSync(
      join(__dirname, "ThreeBodyDeskTap.exe"), [String(process.pid),"normal-start"],
      {input:"",encoding:"ascii",timeout:3500,windowsHide:true,shell:false}
    );
    return result.status===0 && result.stdout.trim()==="reopened";
  } catch { return false; }
}
const primary = !reopenNormally() && app.requestSingleInstanceLock({explicitOpen});
if (!primary) app.quit();
if (primary)
  app
    .whenReady()
    .then(async () => {
      const allowedOrigin = await startCoordinator();
      session.defaultSession.setPermissionRequestHandler(
        (_webContents, _permission, callback) => callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      session.defaultSession.on("will-download", (_event, item) => {
        item.setSaveDialogOptions({ title: "保存文件" });
      });
      const window = new BrowserWindow({
        width: 1360,
        height: 900,
        minWidth: 800,
        minHeight: 600,
        title: "千机 · Qianji",
        frame: false,
        resizable: true,
        icon: join(root, "dist/app-icon.png"),
        show: process.env.TB_DESKTOP_TEST !== "1",
        backgroundColor: "#e9f1ff",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          preload: join(__dirname, "preload.cjs"),
          backgroundThrottling: false,
        },
      });
      // Older self-hosted web clients may still announce the former brand.
      window.on("page-title-updated", (event, title) => {
        if (title === "三体 · Three-Body Problem") event.preventDefault();
      });
      const installationFile = join(
        app.getPath("userData"),
        "installation.json",
      );
      mkdirSync(app.getPath("userData"), { recursive: true });
      let installation;
      try {
        installation = JSON.parse(readFileSync(installationFile, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        installation = { id: randomUUID() };
        writeFileSync(installationFile, JSON.stringify(installation), {
          flag: "wx",
        });
      }
      if (!/^[a-f0-9-]{36}$/.test(installation.id))
        throw new Error("Invalid installation identity");
      const connectionFile = join(app.getPath("userData"), "connection.json");
      const preferencesFile = join(
        app.getPath("userData"),
        "desktop-preferences.json",
      );
      let resident = false;
      try {
        resident =
          JSON.parse(readFileSync(preferencesFile, "utf8")).resident === true;
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      const { createDesktopChat } = await import("./chat.mjs");
      const { createDesktopComputer } = await import("./computer.mjs");
      const { createCompletionRegistry } =
        await import("../runner/completion-registry.mjs");
      const completionRegistry = createCompletionRegistry();
      const { createProviderDiscoveryCache } =
        await import("./provider-cache.mjs");
      const { discoverProvider } = await import("../runner/discovery.mjs");
      const cachedDiscovery = createProviderDiscoveryCache({
        discover: discoverProvider,
      });
      const requestComputer = async (path, method = "GET", body, signal) => {
        if (
          path !== "/state" &&
          !path.startsWith("/computer/") &&
          !/^\/discussions\/[a-f0-9-]+\/private-message$/.test(path)
        )
          throw Error("Invalid computer endpoint");
        const cookies = await window.webContents.session.cookies.get({
          url: allowedOrigin,
        });
        const cookie = cookies
          .filter((c) => c.name === "tb_session")
          .map((c) => c.name + "=" + c.value)
          .join("; ");
        if (!cookie) throw Error("LOGIN_REQUIRED");
        const response = await fetch(allowedOrigin + "/api" + path, {
          method,
          headers: {
            Origin: allowedOrigin,
            "X-TB-Request": "1",
            "Content-Type": "application/json",
            Cookie: cookie,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: "error",
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
            : AbortSignal.timeout(10000),
        });
        if (!response.ok) throw Error("AUTHORITY_CHANGED_" + response.status);
        return await response.json();
      };
      const computer = createDesktopComputer({
        dataDir: app.getPath("userData"),
        installationId: installation.id,
        origin: allowedOrigin,
        request: requestComputer,
        prepareLogin: (job) => accountVault.prepare(job),
        privateWindowOpen: () => vaultWindows.blocked(),
        chooseDirectory: async () => {
          const result = await dialog.showOpenDialog(window, {
            title: "选择此项目允许使用的文件夹 / Choose project folder",
            properties: ["openDirectory"],
          });
          return result.canceled ? null : result.filePaths[0];
        },
        confirmDirectory: async (path) => {
          const result = await dialog.showMessageBox(window, {
            type: "question",
            title: "登记项目文件夹 / Register project folder",
            message: path,
            detail:
              "此文件夹只登记到当前项目。每个智能体的读、写和执行权限需另行审批，可在手机或PC撤销。\nRegister this folder for the current project. Each agent needs separate permission approval; access can be revoked on mobile or PC.",
            buttons: ["取消 / Cancel", "登记文件夹 / Register"],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1;
        },
      });
      const { createNativeSessions } = await import("./native-sessions.mjs");
      const nativeConfig = {
        dataDir: app.getPath("userData"),
        installationId: installation.id,
        origin: allowedOrigin,
        request: requestComputer,
        confirm: async ({ title, detail, group }) => {
          if (window.isDestroyed() || !window.isFocused()) return false;
          deskShare.stop();
          const result = await dialog.showMessageBox(window, {
            type: group ? "warning" : "question",
            title: "千机 · 工作会话",
            message: title,
            detail,
            buttons: [
              "取消 / Cancel",
              group ? "同意在此群使用 / Allow in this group" : "确认 / Confirm",
            ],
            defaultId: 0,
            cancelId: 0,
          });
          return !window.isDestroyed() && result.response === 1;
        },
      };
      const nativeSessions = createNativeSessions(nativeConfig);
      let locked = false,
        suspended = false;
      const unavailable = () => locked || suspended || window.isDestroyed();
      const vaultWindows = require("./vault-window.cjs").createVaultWindows({
        BrowserWindow,
        parent: window,
        powerMonitor,
        stopSharing: () => deskShare.stop(),
      });
      const accountVault = createAccountVault({
        ...nativeConfig,
        unavailable,
        editor: vaultWindows.editor,
        fill: vaultWindows.fill,
        storage: safeStorage,
        confirm: async ({ title, detail, en }) => {
          if (window.isDestroyed() || !window.isFocused()) return false;
          const result = await dialog.showMessageBox(window, {
            type: "question",
            title: en ? "Qianji · Account vault" : "千机 · 账号保险箱",
            message: title,
            detail,
            buttons: en ? ["Cancel", "Confirm"] : ["取消", "确认"],
            defaultId: 0,
            cancelId: 0,
          });
          return !window.isDestroyed() && result.response === 1;
        },
        open: (homepage) => shell.openExternal(homepage),
      });
      const deskShare = createDeskShare({
        window,
        english: !app.getLocale().startsWith("zh"),
        blocked: () => unavailable() || vaultWindows.blocked(),
        tryTap: computer.tryTap,
        installationId: installation.id,
        request: requestComputer,
        dialog,
        screen,
        desktopCapturer,
        globalShortcut,
        powerMonitor,
        BrowserWindow,
      });
      // Only a successful registration from this authenticated app can arm
      // the poller. The server verifies the installation/session binding too.
      const { webRequest } = window.webContents.session;
      webRequest.onCompleted(({ webContentsId, method, url, statusCode }) => {
        if (
          !window.isDestroyed() &&
          webContentsId === window.webContents.id &&
          method === "POST" &&
          url === allowedOrigin + "/api/client-devices" &&
          statusCode >= 200 &&
          statusCode < 300
        )
          deskShare.registered();
      });
      window.once("closed", () => webRequest.onCompleted(null));
      window.once("closed", () => computer.stop());
      const endSession = () => {
        accountVault.invalidate();
        deskShare.stop();
        vaultWindows.closeAll();
        computer.stop();
      };
      const onLock = () => {
        locked = true;
        endSession();
      };
      const onSuspend = () => {
        suspended = true;
        endSession();
      };
      const onUnlock = () => {
        locked = false;
      };
      const onResume = () => {
        suspended = false;
      };
      for (const [name, handler] of Object.entries({
        "lock-screen": onLock,
        "unlock-screen": onUnlock,
        suspend: onSuspend,
        resume: onResume,
      })) {
        powerMonitor.on(name, handler);
        window.once("closed", () => powerMonitor.removeListener(name, handler));
      }
      const onCookie = (_event, cookie) => {
        if (cookie.name === "tb_session") endSession();
      };
      const cookies = session.defaultSession.cookies;
      cookies.on("changed", onCookie);
      window.once("closed", () => cookies.removeListener("changed", onCookie));
      window.webContents.on("render-process-gone", endSession);
      window.webContents.on(
        "did-start-navigation",
        (_event, details, sameDocument, mainFrame) => {
          if (
            typeof details === "object"
              ? details.isMainFrame && !details.isSameDocument
              : mainFrame && !sameDocument
          )
            endSession();
        },
      );
      const chinese = app.getLocale().startsWith("zh");
      const icon = nativeImage.createFromPath(join(root, "dist/app-icon.png"));
      tray = new Tray(icon);
      const name = chinese ? "千机" : "Qianji";
      tray.setToolTip(name);
      installWindowControls({
        ipcMain,
        window,
        updateBadge: process.platform === "win32" ?
          desktopBadges({window,tray,icon,nativeImage,name}) : undefined,
        origin: allowedOrigin,
        notificationClass: windowsAlerts ? Notification : null,
        nativeSessions,
        accountVault: async (action, input) => {
          if (action === "open" || action === "secure")
            return computer.localLogin(() => accountVault(action, input));
          const result = await accountVault(action, input);
          if (!result.code && (action === "remove" || action === "revoke"))
            vaultWindows.closeAll();
          return result;
        },
        deskShare,
        computer,
        chat: createDesktopChat({
          ...nativeConfig,
          discover: cachedDiscovery,
          registry: completionRegistry,
          computer,
          communicate: (job, action) =>
            requestComputer(`/discussions/${job.id}/private-message`, "POST", {
              leaseId: job.leaseId,
              installationId: installation.id,
              recipientId: action.recipientId,
              body: action.body,
            }),
          onRead: (notice) => {
            if (!window.isDestroyed())
              window.webContents.send("three-body:chat-read", notice);
          },
        }),
        device: {
          id: installation.id,
          clientVersion: app.getVersion(),
          name: os.hostname(),
          platform: os.platform() + " " + os.release(),
        },
        providers: {
          inspect: (() => {
            let pending = null,
              last = null,
              checked = 0;
            return async () => {
              if (last && Date.now() - checked < 60000) return last;
              if (pending) return pending;
              pending = (async () => {
                const { providerIds } =
                  await import("../runner/provider-catalog.mjs");
                if (process.env.TB_DESKTOP_TEST === "1")
                  return {
                    installationId: installation.id,
                    snapshots: providerIds.map((provider) => ({
                      provider,
                      status: "not_installed",
                      plan: null,
                      models: [],
                      quota: [],
                      capturedAt: new Date().toISOString(),
                      allowExtraCost: false,
                      reason: "Isolated desktop fixture",
                    })),
                  };
                const snapshots = await Promise.all(
                  providerIds.map((id) =>
                    cachedDiscovery(id, { timeoutMs: 30000 }),
                  ),
                );
                last = {
                  installationId: installation.id,
                  snapshots,
                  computerProtocol: 1,
                  mcpProtocol: 1,
                  chatProviders: completionRegistry.ids(),
                };
                checked = Date.now();
                return last;
              })();
              try {
                return await pending;
              } finally {
                pending = null;
              }
            };
          })(),
        },
        connection: {
          read: () => {
            try {
              return (
                JSON.parse(readFileSync(connectionFile, "utf8")).url || null
              );
            } catch (e) {
              if (e.code === "ENOENT") return null;
              throw e;
            }
          },
          save: (url) =>
            writeFileSync(connectionFile, JSON.stringify({ url }), {
              mode: 0o600,
            }),
        },
        residency: {
          get: () => resident,
          set: (value) => {
            resident = value;
            writeFileSync(preferencesFile, JSON.stringify({ resident }));
          },
        },
      });
      const show = () => {
        if (window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      };
      const reopen = (_event, _args, _cwd, data) => {
        if (shouldReveal(window, data)) show();
      };
      app.on("second-instance", reopen);
      window.once("closed", () => {
        app.removeListener("second-instance", reopen);
        tray.destroy();
      });
      tray.on("click", show);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          {
            label: chinese ? "打开千机" : "Open Qianji",
            click: show,
          },
          { type: "separator" },
          {
            label: chinese ? "退出千机" : "Quit",
            click: () => {
              resident = false;
              app.quit();
            },
          },
        ]),
      );
      window.on("close", (event) => {
        if (resident && !quitting) {
          event.preventDefault();
          window.hide();
        }
      });
      window.removeMenu();
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (officialLogin(url)) void shell.openExternal(url);
        return { action: "deny" };
      });
      window.webContents.on("will-navigate", (event, url) => {
        try {
          if (new URL(url).origin !== allowedOrigin) event.preventDefault();
        } catch {
          event.preventDefault();
        }
      });
      window.webContents.on("will-attach-webview", (event) =>
        event.preventDefault(),
      );
      if (defaultServer && app.isPackaged && allowedOrigin === defaultServer) {
        const { loadInterface } = require("./bundled-ui.cjs");
        await loadInterface(window, allowedOrigin, join(root, "dist"), app.getVersion());
      } else {
        await window.loadURL(allowedOrigin);
      }
    })
    .catch(() => {
      if (process.env.TB_DESKTOP_TEST !== "1")
        dialog.showErrorBox(
          "千机未能启动",
          "请检查网络连接后重新打开千机。已同步的数据会保留。",
        );
      app.quit();
    });
app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  if (!coordinator) return;
  event.preventDefault();
  const timer = setTimeout(() => {
    coordinator.kill();
    app.exit();
  }, 5000);
  coordinator.once("exit", () => {
    clearTimeout(timer);
    app.quit();
  });
  coordinator.postMessage({ kind: "stop" });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
