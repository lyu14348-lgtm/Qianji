import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import { createDirectAlerts } from "../desktop/direct-alerts.cjs";
import { installWindowControls } from "../desktop/window-controls.cjs";

const origin = "https://fixture.invalid";
const file = (name) =>
  readFileSync(new URL("../desktop/" + name, import.meta.url), "utf8");
function fixture() {
  const sent = [],
    shown = [],
    actions = [],
    cookies = new EventEmitter();
  class Toast extends EventEmitter {
    static isSupported = () => true;
    constructor(options) {
      super();
      this.options = options;
    }
    show() {
      shown.push(this);
    }
    close() {
      this.closed = true;
      this.emit("close", { reason: "applicationHidden" });
    }
  }
  const frame = { url: origin + "/" };
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    isDestroyed: () => false,
    session: { cookies },
    send: (...args) => sent.push(args),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => false,
    isMinimized: () => false,
    show: () => actions.push("show"),
    restore: () => actions.push("restore"),
    focus: () => actions.push("focus"),
  });
  return { window, Toast, frame, contents, sent, shown, actions, cookies };
}

test("direct alerts use trusted main-frame IPC, not renderer-supplied notification text", () => {
  const { window, Toast, contents, frame, shown, cookies } = fixture();
  const handlers = new Map();
  installWindowControls({
    window,
    origin,
    notificationClass: Toast,
    ipcMain: {
      handle: (name, handler) => handlers.set(name, handler),
      removeHandler: (name) => handlers.delete(name),
    },
  });
  const notify = handlers.get("three-body:direct-alert");
  const dismiss = handlers.get("three-body:direct-dismiss");
  const event = { sender: contents, senderFrame: frame };
  const id = randomUUID();
  for (const fn of [notify, dismiss]) {
    assert.throws(() => fn({ ...event, sender: {} }, id, "en"), /Untrusted/);
    assert.throws(
      () => fn({ ...event, senderFrame: { ...frame } }, id, "en"),
      /Untrusted/,
    );
    frame.url = "https://foreign.invalid/";
    assert.throws(() => fn(event, id, "en"), /Untrusted/);
    frame.url = origin + "/";
  }
  assert.equal(notify(event, "https://foreign.invalid/", "en"), false);
  assert.equal(notify(event, [id], "en"), false);
  assert.equal(notify(event, id, { body: "sensitive" }), false);
  assert.equal(notify(event, id, "zh-CN", "sensitive"), true);
  assert.deepEqual(shown[0].options, {
    title: "千机",
    body: "你收到了一条新私信。",
  });
  dismiss(event, id);
  assert.equal(shown[0].closed, true);
  assert.equal(notify(event, randomUUID(), "en"), true);
  assert.deepEqual(shown[1].options, {
    title: "Qianji",
    body: "You have a new direct message.",
  });
  window.emit("closed");
  assert.equal(shown[1].closed, true);
  assert.equal(handlers.size, 0);
  assert.equal(cookies.listenerCount("changed"), 0);
  assert.equal(contents.listenerCount("did-navigate"), 0);
  assert.equal(contents.listenerCount("render-process-gone"), 0);
});

test("focus suppresses alerts; background, tray and minimized clicks restore the right direct thread once", () => {
  for (const mode of ["blurred", "tray", "minimized"]) {
    const { window, Toast, shown, actions, sent } = fixture();
    const alerts = createDirectAlerts({ window, origin, Notification: Toast });
    const id = randomUUID();
    window.isFocused = () => true;
    assert.equal(alerts.notify(id, "en"), false);
    window.isFocused = () => false;
    window.isMinimized = () => mode === "minimized";
    window.isVisible = () => mode !== "tray";
    assert.equal(alerts.notify(randomUUID(), "en"), true);
    assert.equal(alerts.notify(id, "en"), true);
    assert.deepEqual(actions, []);
    shown[1].emit("close", { reason: "timedOut" });
    shown[1].emit("click");
    shown[1].emit("click");
    assert.deepEqual(sent, [["three-body:direct-open", id]]);
    assert.deepEqual(
      actions,
      mode === "minimized" ? ["restore", "show", "focus"] : ["show", "focus"],
    );
    alerts.dispose();
  }
});

test("Windows alerts are throttled per chat and globally; replacement invalidates old click targets", () => {
  const { window, Toast, shown, sent } = fixture();
  let now = 0;
  const alerts = createDirectAlerts({
    window,
    origin,
    Notification: Toast,
    clock: () => now,
  });
  const id = randomUUID();
  assert.equal(alerts.notify(id, "en"), true);
  assert.equal(alerts.notify(id, "en"), false);
  now = 5_001;
  assert.equal(alerts.notify(id, "en"), true);
  assert.equal(shown[0].closed, true);
  shown[0].emit("click");
  assert.deepEqual(sent, []);
  assert.equal(alerts.notify(randomUUID(), "en"), true);
  assert.equal(alerts.notify(randomUUID(), "en"), true);
  assert.equal(alerts.notify(randomUUID(), "en"), false);
  now = 15_001;
  assert.equal(alerts.notify(randomUUID(), "en"), true);
  alerts.dispose();
  assert.ok(shown.every((x) => x.closed));
});

test("stale, removed and failed notifications cannot reopen another user's conversation", () => {
  for (const reason of [
    "logout",
    "reload",
    "foreign",
    "read",
    "crash",
    "failed",
    "closed",
  ]) {
    const { window, Toast, frame, contents, cookies, shown, actions, sent } =
      fixture();
    const alerts = createDirectAlerts({ window, origin, Notification: Toast });
    const id = randomUUID();
    assert.equal(alerts.notify(id, "en"), true);
    if (reason === "logout")
      cookies.emit("changed", {}, { name: "tb_session" });
    if (reason === "reload") contents.emit("did-navigate");
    if (reason === "foreign") frame.url = "https://foreign.invalid/";
    if (reason === "read") alerts.dismiss(id);
    if (reason === "crash") contents.emit("render-process-gone");
    if (reason === "failed") shown[0].emit("failed");
    if (reason === "closed") alerts.dispose();
    shown[0].emit("click");
    assert.deepEqual(actions, []);
    assert.deepEqual(sent, []);
    alerts.dispose();
  }
});

test("Windows notifications unavailable or refused leave the app usable", () => {
  const { window, Toast } = fixture();
  const alerts = createDirectAlerts({ window, origin, Notification: Toast });
  Toast.isSupported = () => false;
  assert.equal(alerts.notify(randomUUID(), "en"), false);
  Toast.isSupported = () => true;
  Toast.prototype.show = () => {
    throw Error("OS unavailable");
  };
  assert.equal(alerts.notify(randomUUID(), "en"), false);
  alerts.dispose();
});

test("preload forwards only channel IDs back to the UI and unsubscribes cleanly", async () => {
  const calls = [],
    received = [];
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: async (...args) => calls.push(args),
  });
  let bridge;
  runInNewContext(file("preload.cjs"), {
    require: () => ({
      contextBridge: {
        exposeInMainWorld: (_name, value) => {
          bridge = value;
        },
      },
      ipcRenderer,
    }),
  });
  const id = randomUUID();
  const stop = bridge.onDirectOpen((...args) => received.push(args));
  await bridge.notifyDirect(id, "en", "private");
  ipcRenderer.emit("three-body:direct-open", { secret: "IPC event" }, id);
  stop();
  ipcRenderer.emit("three-body:direct-open", {}, id);
  await bridge.dismissDirect(id);
  assert.deepEqual(received, [[id]]);
  assert.deepEqual(calls, [
    ["three-body:direct-alert", id, "en"],
    ["three-body:direct-dismiss", id],
  ]);
});

test("installed Windows shortcuts and Electron share the same toast identity", () => {
  const main = file("main.cjs");
  const appId = main.match(/app\.setAppUserModelId\("([^"]+)"\)/)[1];
  const clsid = main.match(
    /app\.setToastActivatorCLSID\("\{([A-F0-9-]{36})\}"\)/,
  )[1];
  const shortcuts = file("installer.iss")
    .split(/\r?\n/)
    .filter((row) => row.startsWith("Name:") && row.includes("Filename:"));
  assert.equal(shortcuts.length, 2);
  for (const row of shortcuts) {
    assert.ok(row.includes('AppUserModelID: "' + appId + '"'));
    assert.ok(row.includes('AppUserModelToastActivatorCLSID: "' + clsid + '"'));
  }
});
