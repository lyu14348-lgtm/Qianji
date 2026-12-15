import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
const { installWindowControls } = createRequire(import.meta.url)(
  "../desktop/window-controls.cjs",
);
test("desktop IPC is frame-bound, accepts only window actions and validates saved server origins", async () => {
  const handlers = new Map(),
    frame = { url: "http://127.0.0.1:4318/" };
  const window = Object.assign(new EventEmitter(), {
    webContents: { mainFrame: frame },
    pinned: false,
    maximized: false,
    minimized: false,
    isAlwaysOnTop() {
      return this.pinned;
    },
    setAlwaysOnTop(v) {
      this.pinned = v;
    },
    isMaximized() {
      return this.maximized;
    },
    maximize() {
      this.maximized = true;
    },
    unmaximize() {
      this.maximized = false;
    },
    minimize() {
      this.minimized = true;
    },
    hide() {},
    close() {},
  });
  let url = null;
  let resident = false;
  installWindowControls({
    window,
    origin: "http://127.0.0.1:4318",
    device: { id: "fixture" },
    providers: {
      inspect: async () => ({ snapshots: [], installationId: "fixture" }),
    },
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    connection: {
      read: () => url,
      save: (value) => {
        url = value;
      },
    },
    residency: {
      get: () => resident,
      set: (value) => {
        resident = value;
      },
    },
  });
  const event = { sender: window.webContents, senderFrame: frame },
    action = handlers.get("three-body:window");
  assert.equal(action(event, "pin").pinned, true);
  assert.equal(action(event, "resident").resident, true);
  assert.equal(action(event, "maximize").maximized, true);
  action(event, "minimize");
  assert.equal(window.minimized, true);
  assert.throws(() => action(event, "execute_command"));
  assert.throws(() =>
    action({ ...event, senderFrame: { url: frame.url } }, "pin"),
  );
  const inspect = handlers.get("three-body:providers");
  assert.deepEqual((await inspect(event)).snapshots, []);
  await assert.rejects(
    inspect({ ...event, senderFrame: { url: frame.url } }),
    /Untrusted desktop caller/,
  );
  const connection = handlers.get("three-body:connection");
  assert.throws(() => connection(event, "http://untrusted.invalid"));
  assert.throws(() =>
    connection(event, "https://user:password@example.invalid"),
  );
  assert.equal(
    connection(event, "https://qianji.example.org").restartRequired,
    true,
  );
  assert.equal(url, "https://qianji.example.org");
  window.emit("closed");
  assert.equal(handlers.size, 0);
});
