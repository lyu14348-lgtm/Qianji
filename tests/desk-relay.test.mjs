import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { platformFixture } from "./fixtures/platform.mjs";
import { createDeskShare } from "../desktop/desk-share.cjs";

// Use the actual HTTP service, SQLite, host polling and tap protocol together.
// Only the screen, native indicator and input device are synthetic.
test("a minimized desktop serves its owner then an invited phone and stops on revocation", async (t) => {
  const { owner, app, user, channel: channelId } = await platformFixture(t);
  const { db } = app;
  const installationId = randomUUID(),
    memberId = randomUUID();
  db.prepare("INSERT INTO users VALUES (?,?,?,?,?)").run(
    memberId,
    "群成员",
    "fixture",
    "member",
    new Date().toISOString(),
  );
  db.prepare("INSERT INTO channel_members VALUES(?,?)").run(
    channelId,
    memberId,
  );
  function phone(id) {
    const cookie = randomUUID();
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      createHash("sha256").update(cookie).digest("hex"),
      id,
      Date.now() + 3600000,
    );
    return async (op, body, status = 200) => {
      const res = await owner("/desk-view/" + op, "POST", body, undefined, {
        Cookie: "tb_session=" + cookie,
      });
      assert.equal(res.status, status, op);
      return res.data;
    };
  }
  const me = phone(user.id),
    guest = phone(memberId);
  const client = {
    id: installationId,
    name: "书房电脑",
    kind: "desktop",
    platform: "win32",
  };
  assert.equal((await owner("/client-devices", "POST", client)).status, 200);
  const emitter = (props = {}) => Object.assign(new EventEmitter(), props);
  let visible = false,
    protectedApp = false,
    prompts = 0,
    taps = 0,
    unsafe = 0,
    shots = 0;
  const window = emitter({
    isDestroyed: () => false,
    isVisible: () => false,
    isMinimized: () => true,
    setContentProtection: (on) => {
      protectedApp = on;
    },
    webContents: emitter({
      isDestroyed: () => false,
      session: { cookies: emitter() },
    }),
  });
  class Bar extends EventEmitter {
    webContents = emitter({ setWindowOpenHandler() {} });
    setAlwaysOnTop() {}
    setContentProtection() {}
    async loadURL() {}
    showInactive() {
      visible = true;
    }
    isVisible() {
      return visible;
    }
    isAlwaysOnTop() {
      return true;
    }
    isDestroyed() {
      return false;
    }
    destroy() {
      visible = false;
      this.emit("closed");
    }
  }
  const display = {
    id: 42,
    bounds: { width: 1100, height: 750 },
    workArea: { x: 0, y: 0, width: 1100, height: 750 },
  };
  const picture = {
    isEmpty: () => false,
    getSize: () => display.bounds,
    toJPEG: () => Buffer.from([255, 216, 255, 224, 1, 255, 217]),
    crop: () => ({ toBitmap: () => Buffer.from([1]) }),
  };
  const host = createDeskShare({
    window,
    installationId,
    BrowserWindow: Bar,
    globalShortcut: { register:()=>true,isRegistered:()=>true,unregister(){} },
    dialog: {
      showMessageBox() {
        prompts++;
        throw Error("unexpected pairing");
      },
    },
    screen: emitter({
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
    }),
    powerMonitor: emitter({ getSystemIdleState: () => "active" }),
    desktopCapturer: {
      async getSources() {
        shots++;
        if (!visible || !protectedApp) unsafe++;
        return [{ display_id: "42", thumbnail: picture }];
      },
    },
    createGuard: async () => ({ safe: async () => true, close() {} }),
    createTap: async () => ({
      probe: async () => "fixture",
      prepare: async (stamp, x, y) =>
        stamp === "fixture" && x === 0.4 && y === 0.2,
      invoke: async () => {
        taps++;
        return true;
      },
      close() {},
    }),
    request: async (path, method, body) => {
      const res = await owner(path, method, body);
      if (res.status !== 200) throw Error("AUTHORITY_CHANGED_" + res.status);
      return res.data;
    },
  });
  t.after(() => window.emit("closed"));
  const until = async (fn) => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const value = await fn();
      if (value) return value;
      await wait(60);
    }
    assert.fail("desktop state transition timed out");
  };
  host.registered();
  await until(async () =>
    (await me("options", { channelId })).computers.some(
      (c) => c.online && c.installationId === installationId,
    ),
  );
  assert.equal(shots, 0);
  const target = { channelId, installationId };
  async function checkViewer(who, viewer, isGuest) {
    const frame = await until(async () => {
      const f = await who("frame", { viewer });
      return f.tapReady && f.image && f;
    });
    assert.equal(host("status").guest, isGuest);
    assert.ok(visible && protectedApp);
    assert.equal(prompts, 0);
    const { seq } = frame;
    await who("tap", { viewer, seq, x: 0.4, y: 0.2 });
    await until(async () => {
      const f = await who("frame", { viewer });
      return f.tapSeq === seq && f.tapResult === "done";
    });
  }
  const direct = await me("connect", target);
  await checkViewer(me, direct.viewer, false);
  await me("stop", { viewer: direct.viewer });
  await until(() => !visible);
  const invitation = await me("invite", { ...target, memberId, minutes: 17 });
  assert.match(invitation.code, /^\d{4}$/);
  assert.equal(invitation.remainingMs, 17 * 60000);
  const { viewer } = await guest("redeem", {
    channelId,
    code: invitation.code,
  });
  await checkViewer(guest, viewer, true);
  await me("revoke", { channelId, grantId: invitation.id });
  await guest("frame", { viewer }, 410);
  await guest("tap", { viewer, seq: 1, x: 0.4, y: 0.2 }, 410);
  await until(() => !visible);
  assert.equal(taps, 2);
  assert.equal(unsafe, 0);
  assert.equal(protectedApp, false);
});
