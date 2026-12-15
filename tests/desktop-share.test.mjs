import { test } from "node:test";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createDeskShare, edgeLight } from "../desktop/desk-share.cjs";

function fixture(
  t,
  {
    allow = true,
    watch = true,
    wrong = false,
    held = false,
    tap = false,
    multi = false,
    permit = true,
    elevated = false,
    aspect = true,
    delayPermit = false,
    holdCheck = false,
    uncertain = false,
    busy = false,
    latency = 0,
    skew = 0,
    guard = true,
    shortcut,
    tapOptions=()=>{},
    claim,
    pending = !!claim,
    holdPoll = false,
    direct=false,
    pointer,
  } = {},
) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let now = 10,
    bar,
    shots = 0,
    release,
    paired = watch;
  let invoked = 0,
    secure = false,
    stamp = "123:456",
    picture = 1,
    ack,
    tapReason,
    protectedWindow = false,
    readOnly = false;
  const frames = [],
    requests = [],
    dialogs = [];
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    session: { cookies: new EventEmitter() },
  });
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isFocused: () => true,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    setContentProtection: (value) => {
      protectedWindow = value;
    },
  });
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => (multi ? [{}, {}] : [{}]),
    getPrimaryDisplay: () => ({
      id: 1337,
      bounds: { width: 2200, height: aspect ? 1500 : 1200 },
      workArea: { width: 1280, x: 0, y: 0 },
    }),
  });
  const powerMonitor = Object.assign(new EventEmitter(), {
    getSystemIdleState: () => "active",
  });
  class Indicator extends EventEmitter {
    constructor(options) {
      super();
      bar = this;
      this.visible = false;
      this.destroyed = false;
      assert.equal(options.alwaysOnTop, true);
      assert.equal(options.webPreferences.nodeIntegration, false);
      assert.equal(options.webPreferences.javascript, false);
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: () => {},
      });
    }
    setShape(regions) { this.regions=regions; }
    setAlwaysOnTop() {}
    setContentProtection(active) {
      assert.equal(active, true);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.visible = false;
      this.emit("closed");
    }
    isVisible() {
      return this.visible;
    }
    isAlwaysOnTop() {
      return true;
    }
    async loadURL(url) {
      assert.ok(!url.includes("12345678"));
      this.html = decodeURIComponent(url);
    }
    showInactive() {
      this.visible = true;
    }
  }
  const dialog = {
    showMessageBox: async (_win, params) => {
      dialogs.push(params);
      if (
        dialogs.length === 1 ||
        (params.type === "question" && !multi && !elevated)
      )
        return { response: allow ? 1 : 0 };
      if ((multi || elevated) && dialogs.length === 2) return { response: 0 };
      return new Promise((resolve) =>
        params.signal.addEventListener("abort", () => resolve({ response: 0 })),
      );
    },
  };
  const request = async (path, method, body, signal) => {
    const action = path.split("/").at(-1);
    requests.push(action);
    assert.equal(method, "POST");
    if (action === "poll") {
      assert.deepEqual(body, { installationId: "local-pc" });
      if (holdPoll)
        await new Promise((resolve) => {
          release = resolve;
        });
      if (!pending) return { pending: false };
      pending = false;
      return {
        pending: true,
        host: "a".repeat(64),
        remainingMs: 3600000,
        guest: false,
        viewerName: "Me",
        allowTap: tap,
        ...claim,
      };
    }
    if (action === "start") {
      assert.deepEqual(Object.keys(body).sort(), [
        "agentId",
        ...(tap ? ["allowTap"] : []),
        "channelId",
        "installationId",
        "workspaceId",
      ]);
      return {
        host: "a".repeat(64),
        code: "12345678",
        expires: now + 300000 + skew,
        remainingMs: 300000,
      };
    }
    if (action === "permit") {
      assert.equal(shots, 3, "permit follows final visual check");
      if (delayPermit) now += 700;
      return { ok: permit };
    }
    if (action === "publish") {
      now += latency;
      assert.equal(signal.aborted, false);
      assert.equal(body.host, "a".repeat(64));
      if (body.allowTap === false) readOnly = true;
      if (body.repeat) {
        assert.ok(direct);
        assert.equal(body.repeat,frames.length);
        frames.push("");
      }
      if (body.image) {
        if (tap && !readOnly) assert.equal(body.tapReady, aspect && !!stamp);
        else assert.equal(body.tapReady, undefined);
        frames.push(body.image);
      }
      if (body.tapResult) {
        ack = body.tapResult;
        tapReason = body.tapReason;
      }
      return {
        watching: paired, directTouch:direct&&body.directTouch===true,
        seq: frames.length,
        ...((body.image||body.repeat) && tap && !readOnly && frames.length === 2
          ? { tap: { ticket: "1".repeat(64), seq: 1, x: 0.4, y: 0.2, ...(pointer?{pointer}:{}) } }
          : {}),
      };
    }
    assert.equal(action, "stop");
    return {};
  };
  const desktopCapturer = {
    getSources: async (options) => {
      assert.ok(bar?.visible, "Never capture before showing stop control");
      assert.equal(protectedWindow, true);
      if (dialogs.length) assert.equal(dialogs[1].signal.aborted, true);
      assert.deepEqual(options.types, ["screen"]);
      assert.deepEqual(options.thumbnailSize, {
        width: 1100,
        height: aspect ? 750 : 600,
      });
      shots++;
      if (held || (holdCheck && shots === 3))
        await new Promise((resolve) => {
          release = resolve;
        });
      const sample = picture;
      const image = {
        crop: () => ({ toBitmap: () => Buffer.from([sample]) }),
        getSize: () => ({ width: 1100, height: 750 }),
        isEmpty: () => false,
        toJPEG: (q) =>
          q > 56
            ? Buffer.alloc(100000)
            : Buffer.from([255, 216, 255, direct?sample:10, 255, 217]),
      };
      return [
        {
          display_id: "19",
          thumbnail: { isEmpty: () => assert.fail("wrong display") },
        },
        ...(wrong ? [] : [{ display_id: "1337", thumbnail: image }]),
      ];
    },
  };
  const invoke = createDeskShare({
    window,
    screen,
    powerMonitor,
    desktopCapturer,
    dialog,
    BrowserWindow: Indicator,
    globalShortcut: shortcut ?? {
      register: key => key === "Escape",
      isRegistered: key => key === "Escape",
      unregister: key => assert.equal(key, "Escape"),
    },
    installationId: "local-pc",
    request,
    blocked: () => secure,
    createGuard: async () => ({ safe: async () => guard, close: () => {} }),
    tryTap: (fn) => (busy ? false : fn()),
    createTap: async (options) => {
      tapOptions(options);
      if (elevated) throw Error("TAP_ELEVATED");
      return {
        directTouch:direct, editable:async()=>true,ownerPointer: !!pointer, textInput:!!pointer,
        pointer:async(expected,x,y,value)=>expected===stamp&&x===.4&&y===.2&&value===pointer,
        probe: async () => stamp,
        prepare: async (expected, x, y) =>
          stamp === expected && x === 0.4 && y === 0.2,
        invoke: async () => {
          invoked++;
          if (uncertain) throw Error("TAP_UNCERTAIN");
          return true;
        },
        close: () => {},
      };
    },
    now: () => now,
  });
  const scope = {
    instance: randomUUID(),
    allowTap: tap,
    channelId: "demo",
    agentId: "agent-codex",
    workspaceId: "local",
  };
  const call = (action) => invoke(action, scope);
  const tick = async (ms = 1000) => {
    now += ms;
    t.mock.timers.tick(ms);
    await flush();
  };
  t.after(() => window.emit("closed"));
  return {
    call,
    invoke,
    status: () => invoke("status"),
    registered: async () => {
      invoke.registered();
      await flush();
    },
    protectedWindow: () => protectedWindow,
    blockGuard: () => {
      guard = false;
    },
    readOnly: () => readOnly,
    tick,
    dialogs,
    requests,
    frames,
    window,
    powerMonitor,
    shots: () => shots,
    secure: () => {
      secure = true;
    },
    switch: () => {
      stamp = "789:123";
    },
    unsupported: () => {
      stamp = null;
    },
    change: () => {
      picture++;
    },
    taps: () => invoked,
    ack: () => ack,
    reason: () => tapReason,
    setPair: (value) => {
      paired = value;
    },
    bar: () => bar,
    release: () => release(),
  };
}

test("native registration enables one poll every 2.5s, never captures on idle or exposes a renderer claim", async (t) => {
  const f = fixture(t);
  await f.tick(3000);
  assert.deepEqual(f.requests, []);
  assert.throws(() => f.call("poll"), /Invalid preview/);
  await f.registered();
  await f.registered();
  assert.deepEqual(f.requests, ["poll"]);
  assert.deepEqual(f.status(), { phase: "off", online: true });
  await f.tick(2499);
  assert.deepEqual(f.requests, ["poll"]);
  await f.tick(1);
  assert.deepEqual(f.requests, ["poll", "poll"]);
  assert.equal(f.shots(), 0);
  assert.equal(f.bar(), undefined);
  f.window.webContents.session.cookies.emit(
    "changed",
    {},
    { name: "tb_session" },
  );
  await f.tick(3000);
  assert.deepEqual(f.status(), { phase: "off", online: false });
  assert.equal(f.requests.length, 2);
});

test("same account works minimized without a renderer pulse or five-minute timeout, compact stop surface ends it", async (t) => {
  const f = fixture(t, { claim: {}, tap: true });
  f.window.isVisible = () => false;
  f.window.isMinimized = () => true;
  f.window.isFocused = () => false;
  await f.registered();
  assert.deepEqual(f.dialogs, []);
  assert.deepEqual(f.requests, ["poll", "publish", "publish"]);
  assert.equal(f.status().phase, "sharing");
  assert.equal(f.status().guest, false);
  assert.equal(f.status().canTap, true);
  assert.equal(f.frames.length, 1);
  assert.ok(!JSON.stringify(f.status()).includes("a".repeat(64)));
  assert.doesNotMatch(f.bar().html, /我的手机|远程协助中|<small>|#a0122a/);
  assert.match(f.bar().html, /#329eff/);
  assert.deepEqual(f.bar().regions,[{x:0,y:0,width:84,height:8}]);
  f.window.emit("hide");
  f.window.emit("minimize");
  f.window.webContents.emit(
    "did-start-navigation",
    {},
    { isMainFrame: true, isSameDocument: true },
  );
  for (let i = 0; i < 80; i++) await f.tick(4000);
  assert.equal(f.status().phase, "sharing");
  assert.equal(f.requests.filter((x) => x === "poll").length, 1);
  f.bar().webContents.emit("will-navigate", { preventDefault() {} });
  assert.equal(f.status().phase, "off");
  assert.equal(f.requests.at(-1), "stop");
  assert.equal(f.protectedWindow(), false);
  const count = f.shots();
  await f.tick(3000);
  assert.equal(f.shots(), count);
});

test("guest identity remains text and each guest connection ends on its own expiry", async (t) => {
  const f = fixture(t, {
    claim: {
      guest: true,
      viewerName: "<img src=x>&\u202eLin",
      remainingMs: 1800,
    },
  });
  await f.registered();
  assert.equal(f.status().guest, true);
  assert.match(f.bar().html, /群成员 · <bdi>&lt;img src=x&gt;&amp;Lin/);
  assert.doesNotMatch(f.bar().html, /<img|\u202e/);
  await f.tick(1000);
  await f.tick(1000);
  assert.equal(f.status().reason, "expired");
  assert.equal(f.requests.at(-1), "stop");
  assert.equal(f.bar().visible, false);
});

for (const reason of ["multi", "elevated"])
  test(
    "capability downgrade to read-only reaches phone: " + reason,
    async (t) => {
      const f = fixture(t, { claim: {}, tap: true, [reason]: true });
      await f.registered();
      await f.tick();
      assert.equal(f.readOnly(), true);
      assert.equal(f.status().canTap, false);
      assert.equal(f.frames.length, 2);
      assert.equal(f.taps(), 0);
      assert.deepEqual(f.dialogs, []);
    },
  );

for (const reason of [
  "lock",
  "logout",
  "private",
  "guard",
  "bar",
  "leave",
  "offline",
  "display",
  "app",
  "hostStop",
])
  test(
    "automatic sharing drops an outstanding frame on " + reason,
    async (t) => {
      const f = fixture(t, { claim: {}, held: true });
      await f.registered();
      assert.equal(f.shots(), 1);
      if (reason === "lock") f.powerMonitor.emit("lock-screen");
      if (reason === "logout")
        f.window.webContents.session.cookies.emit(
          "changed",
          {},
          { name: "tb_session" },
        );
      if (reason === "private") f.secure();
      if (reason === "guard") f.blockGuard();
      if (reason === "bar") f.bar().emit("hide");
      if (reason === "leave") f.bar().emit("always-on-top-changed", {}, false);
      if (reason === "offline")
        f.window.webContents.emit("render-process-gone");
      if (reason === "display") f.bar().emit("closed");
      if (reason === "app")
        f.window.webContents.emit(
          "did-start-navigation",
          {},
          { isMainFrame: true, isSameDocument: false },
        );
      if (reason === "hostStop") f.invoke("stop");
      f.release();
      await flush();
      assert.equal(f.frames.length, 0);
      assert.equal(f.status().phase, "off");
      assert.equal(f.protectedWindow(), false);
      assert.equal(f.requests.at(-1), "stop");
    },
  );

test("no pixels are taken when viewer has left, a security check fails or a guest claim is invalid", async (t) => {
  const f = fixture(t, { claim: {}, watch: false });
  await f.registered();
  assert.equal(f.shots(), 0);
  assert.equal(f.requests.at(-1), "stop");
});

for (const reason of ["guard", "guest", "expiry", "unknown"])
  test("fails closed before capture: " + reason, async (t) => {
    const f = fixture(t, {
      guard: reason !== "guard",
      claim:
        reason === "guest"
          ? { guest: true, viewerName: "" }
          : reason === "expiry"
            ? { guest: true, remainingMs: 86400001 }
            : reason === "unknown"
              ? { guest: undefined }
              : {},
    });
    await f.registered();
    assert.equal(f.shots(), 0);
    assert.equal(f.requests.at(-1), "stop");
  });

test("an outstanding claim is invalidated on logout before helper or capture", async (t) => {
  const f = fixture(t, { claim: {}, holdPoll: true });
  await f.registered();
  f.window.webContents.session.cookies.emit(
    "changed",
    {},
    { name: "tb_session" },
  );
  f.release();
  await flush();
  assert.deepEqual(f.requests, ["poll", "stop"]);
  assert.equal(f.shots(), 0);
  assert.equal(f.bar(), undefined);
});

test("private operations inhibit new claims through the entire native prompt", async (t) => {
  const f = fixture(t, { claim: {} });
  await f.invoke.protect(async () => {
    await f.registered();
    await f.tick(3000);
    assert.deepEqual(f.requests, []);
  });
  await f.tick(2500);
  assert.equal(f.status().phase, "sharing");
  assert.equal(f.shots(), 1);
  await f.invoke.protect(async () => {
    assert.equal(f.status().phase, "off");
    await f.tick(3000);
    assert.equal(f.requests.at(-1), "stop");
  });
});

for (const trigger of [
  "left",
  "Escape",
  "Enter",
  " ",
  "did-start-navigation",
  "did-navigate",
  "did-navigate-in-page",
])
  test(
    "native stop remains effective without will-navigate: " + trigger,
    async (t) => {
      const f = fixture(t, { claim: {} });
      await f.registered();
      const bar = f.bar();
      assert.equal(f.status().phase, "sharing");
      let prevented = false;
      const event = {
        preventDefault() {
          prevented = true;
        },
      };
      if (trigger.startsWith("did-")) bar.webContents.emit(trigger, {});
      else {
        if (trigger === "left")
          bar.webContents.emit("before-mouse-event", event, {
            type: "mouseDown",
            button: "left",
          });
        else
          bar.webContents.emit("before-input-event", event, { key: trigger });
        assert.ok(prevented);
      }
      assert.equal(f.status().phase, "off");
      assert.equal(bar.visible, false);
      assert.equal(f.requests.at(-1), "stop");
      const captured = f.shots();
      await f.tick();
      assert.equal(f.shots(), captured);
    },
  );

test("a declined desktop consent never starts a session, selects a screen or sends a frame", async (t) => {
  const f = fixture(t, { allow: false });
  assert.equal((await f.call("start")).phase, "off");
  assert.equal(f.dialogs[0].defaultId, 0);
  assert.deepEqual(f.requests, []);
  assert.equal(f.shots(), 0);
  assert.throws(() => f.call("remote-key-press"), /Invalid preview/);
});

test("no capture before pairing, no pixels or pairing secrets in IPC, stop button terminates immediately", async (t) => {
  const f = fixture(t, { watch: false });
  const initial = await f.call("start");
  assert.deepEqual(Object.keys(initial).sort(), ["canTap", "expires", "phase"]);
  await f.tick();
  assert.equal(f.shots(), 0);
  assert.equal(f.call("pulse").phase, "pairing");
  f.setPair(true);
  await f.tick();
  assert.equal(f.call("pulse").phase, "sharing");
  await f.tick();
  assert.equal(f.frames.length, 1);
  assert.match(f.frames[0], /^\/9j\//);
  assert.ok(f.frames[0].length < 120000);
  f.bar().webContents.emit("will-navigate", { preventDefault() {} });
  assert.equal(f.call("pulse").phase, "off");
  assert.equal(f.requests.at(-1), "stop");
  await f.tick();
  assert.equal(f.frames.length, 1);
});

for (const reason of [
  "ok",
  "switch",
  "change",
  "secure",
  "permit",
  "multi",
  "elevated",
  "aspect",
  "unsupported",
  "late",
  "busy",
  "deny",
])
  test(
    "mocked local UIA tap is owner-approved and frame-bound: " + reason,
    async (t) => {
      const f = fixture(t, {
        tap: true,
        multi: reason === "multi",
        elevated: reason === "elevated",
        delayPermit: reason === "late",
        busy: reason === "busy",
        aspect: reason !== "aspect",
        permit: reason !== "permit",
        allow: reason !== "deny",
      });
      const state = await f.call("start");
      assert.match(f.dialogs[0].buttons[1], /点按/);
      if (reason === "multi" || reason === "deny" || reason === "elevated") {
        if (reason === "elevated")
          assert.match(f.dialogs[1].detail, /管理员身份/);
        assert.equal(state.phase, "off");
        assert.equal(f.requests.length, 0);
        return;
      }
      await flush();
      assert.equal(f.call("pulse").canTap, true);
      await f.tick();
      assert.equal(f.taps(), 0);
      if (
        reason === "switch" ||
        reason === "change" ||
        reason === "secure" ||
        reason === "unsupported"
      )
        f[reason]();
      await f.tick();
      await f.tick();
      assert.equal(f.taps(), reason === "ok" ? 1 : 0);
      if (reason === "secure") assert.equal(f.call("pulse").phase, "off");
      else assert.equal(f.ack(), reason === "ok" ? "done" : "blocked");
      if (reason === "busy") {
        assert.equal(f.reason(), "busy");
        assert.ok(!f.requests.includes("permit"));
      }
      if (reason === "late") assert.equal(f.reason(), "delayed");
      if (reason === "change") assert.equal(f.reason(), "changed");
      if (
        reason === "change" ||
        reason === "unsupported" ||
        reason === "aspect"
      )
        assert.ok(!f.requests.includes("permit"));
    },
  );

test("stop during the last visual check cancels the permit and the invocation", async (t) => {
  const f = fixture(t, { tap: true, holdCheck: true });
  await f.call("start");
  await flush();
  await f.tick();
  await f.tick();
  assert.equal(f.shots(), 3);
  f.call("stop");
  f.release();
  await flush();
  assert.equal(f.taps(), 0);
  assert.ok(!f.requests.includes("permit"));
});
test("uncertain invocation stops sharing without a false blocked receipt or a retry", async (t) => {
  const f = fixture(t, { tap: true, uncertain: true });
  await f.call("start");
  await flush();
  await f.tick();
  await f.tick();
  await f.tick();
  assert.equal(f.taps(), 1);
  assert.equal(f.ack(), undefined);
  assert.equal(f.call("pulse").phase, "off");
  assert.equal(f.call("pulse").reason, "uncertain");
});

test("clock skew does not break pairing and network delay is not added to the target interval", async (t) => {
  const f = fixture(t, { latency: 300, skew: -610000 });
  await f.call("start");
  await flush();
  assert.equal(f.call("pulse").phase, "sharing");
  await f.tick(699);
  assert.equal(f.shots(), 0);
  await f.tick(1);
  assert.equal(f.shots(), 1);
  await f.tick(700);
  assert.equal(f.shots(), 2);
});

test("disconnect cannot resume frames or bypass a new PC confirmation", async (t) => {
  const f = fixture(t);
  await f.call("start");
  await flush();
  await f.tick();
  f.setPair(false);
  await f.tick();
  assert.equal(f.call("pulse").reason, "disconnected");
  const captured = f.shots();
  await f.tick(3500);
  assert.equal(f.shots(), captured);
  await f.call("start");
  await flush();
  assert.equal(f.call("pulse").phase, "pairing");
  assert.equal(f.dialogs.filter((d) => d.type === "question").length, 2);
  assert.equal(f.shots(), captured);
});

test("a locked PC cancels a frame still being created", async (t) => {
  const f = fixture(t, { held: true });
  await f.call("start");
  await flush();
  await f.tick();
  assert.equal(f.shots(), 1);
  f.powerMonitor.emit("lock-screen");
  f.release();
  await flush();
  assert.equal(f.frames.length, 0);
  assert.equal(f.call("pulse").phase, "off");
});

for (const reason of [
  "minimize",
  "hide",
  "logout",
  "lost",
  "leave",
  "wrong",
  "offline",
  "deadline",
  "watchdog",
])
  test("read-only preview stops on " + reason, async (t) => {
    const f = fixture(t, { wrong: reason === "wrong" });
    await f.call("start");
    await flush();
    if (reason === "logout")
      f.window.webContents.session.cookies.emit(
        "changed",
        {},
        { name: "tb_session" },
      );
    if (reason === "lost") f.setPair(false);
    if (reason === "leave") f.call("stop");
    if (reason === "offline") f.window.webContents.emit("render-process-gone");
    if (reason === "minimize" || reason === "hide") f.window.emit(reason);
    if (reason === "deadline") {
      for (let i = 0; i < 75; i++) {
        await f.tick(4000);
        f.call("pulse");
      }
    } else if (reason === "watchdog") await f.tick(5000);
    else await f.tick();
    assert.equal(f.call("pulse").phase, "off");
    assert.equal(f.requests.at(-1), "stop");
    assert.equal(f.bar().visible, false);
    if (!["lost", "deadline"].includes(reason))
      assert.equal(f.frames.length, 0);
  });

test("Blue perimeter covers the display but never takes focus or pointer events",async()=>{
  let stopped=0;
  class Light extends EventEmitter{
    constructor(o){super();this.options=o;this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(){}})}
    setIgnoreMouseEvents(v){this.ignored=v}
    setAlwaysOnTop(v,z){this.layer=z}
    async loadURL(url){this.html=decodeURIComponent(url)}
  }
  const {edge,ready}=edgeLight(Light,{bounds:{x:0,y:0,width:1920,height:1080}},()=>stopped++);
  await ready;
  assert.equal(edge.options.width,1920);assert.equal(edge.options.height,1080);
  assert.equal(edge.options.transparent,true);assert.equal(edge.options.focusable,false);
  assert.equal(edge.options.webPreferences.javascript,false);assert.equal(edge.ignored,true);
  assert.equal(edge.layer,"floating");assert.match(edge.html,/#45bbff/);assert.match(edge.html,/prefers-reduced-motion/);
  edge.emit("hide");assert.equal(stopped,1);
});

for(const [name,claim,permit,allowed] of [
  ["owner",{},true,true],["guest",{guest:true,viewerName:"member",remainingMs:60000},true,false],["revoked",{},false,false]
]) test("Desktop drag is gated by fresh permission for "+name,async t=>{
  const f=fixture(t,{claim,tap:true,permit,pointer:{kind:"drag",x:.7,y:.6}});
  await f.registered();await f.tick();
  assert.equal(f.taps(),allowed?1:0);
  assert.equal(f.ack(),allowed?"done":"blocked");
});

test("Direct touch posts unchanged frames as metadata and picks up input on the next 90ms tick",async t=>{
  const f=fixture(t,{claim:{},tap:true,direct:true,pointer:{kind:"double"}});
  await f.registered();assert.ok(f.frames[0]);
  await f.tick(89);assert.equal(f.frames.length,1);
  await f.tick(1);assert.equal(f.frames[1],"");
  assert.equal(f.taps(),1);assert.equal(f.ack(),"done");
  f.change();await f.tick(4);assert.ok(f.frames[2]);
});


test("Escape stops the active stream outside the app and is released on exit", async t => {
  let escape, removed = 0;
  const shortcut = {
    register(key, fn) { assert.equal(key,"Escape"); escape=fn; return true; },
    isRegistered(key) { return key==="Escape" && !!escape; },
    unregister(key) { assert.equal(key,"Escape"); escape=undefined; removed++; },
  };
  const f=fixture(t,{claim:{},shortcut});
  assert.equal(escape,undefined);
  await f.registered();
  assert.equal(f.status().phase,"sharing");
  f.window.isFocused=()=>false;
  const callback=escape;
  callback(); callback();
  assert.equal(removed,1);
  assert.equal(escape,undefined);
  assert.equal(f.status().phase,"off");
  assert.equal(f.requests.at(-1),"stop");
});

test("An occupied Escape shortcut prevents capture and remains untouched",async t=>{
  const f=fixture(t,{claim:{},shortcut:{
    register(){return false;},isRegistered(){return false;},unregister(){assert.fail("unrelated shortcut");}
  }});
  await f.registered();
  assert.equal(f.shots(),0);
  assert.equal(f.status().phase,"off");
  assert.equal(f.requests.at(-1),"stop");
});

for (const guest of [true,false]) {
  test("Only authenticated owner claims can use ordinary desktop applications, guest="+guest,async t=>{
    const scopes=[];
    const f=fixture(t,{claim:{guest,viewerName:"Lin"},tap:true,tapOptions:options=>scopes.push(options.ownerDesktop)});
    await f.registered();
    assert.deepEqual(scopes,[!guest]);
    assert.equal(f.status().phase,"sharing");
    f.invoke.stop();
  });
}

import {frameInterval} from "../desktop/desk-share.cjs";
test("Adaptive capture slows preview and congestion, prioritizes replies and motion",()=>{

  assert.equal(frameInterval({},false),185);
  assert.equal(frameInterval({expanded:true},false),60);
  assert.equal(frameInterval({expanded:true,unchanged:8},false),95);
  assert.equal(frameInterval({expanded:true,congested:true},false),125);
  assert.equal(frameInterval({expanded:true,congested:true},true),0);
});
