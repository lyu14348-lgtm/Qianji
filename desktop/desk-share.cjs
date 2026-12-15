// Only the registered desktop session may claim an active viewer. Never pass
// the host token, frames, or native input operations to the renderer.
const ROOT = "/computer/desk-view/";
const { createDeskTap, createDeskGuard } = require("./desk-tap.cjs");
const MAX_AGE = 300000;
const POLL_INTERVAL = 2500;
const safeName = (name) =>
  Array.from(
    String(name ?? "")
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .trim(),
  )
    .slice(0, 40)
    .join("");
// Mouse-transparent decoration below the independent, always reachable stop bar.
function edgeLight(BrowserWindow, display, stop) {
  const edge = new BrowserWindow({
    ...display.bounds, show:false, frame:false, transparent:true, focusable:false,
    hasShadow:false, alwaysOnTop:true, skipTaskbar:true, movable:false, resizable:false,
    minimizable:false, maximizable:false, fullscreenable:false, enableLargerThanScreen:true,
    webPreferences:{nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true,
      javascript:false, partition:"desk-light"}
  });
  try {
    edge.setIgnoreMouseEvents(true);
    edge.setAlwaysOnTop(true, "floating");
    edge.webContents.setWindowOpenHandler(() => ({action:"deny"}));
    edge.webContents.on("will-navigate",e=>e.preventDefault());
    edge.webContents.on("render-process-gone", stop);
    edge.on("closed",stop);
    edge.on("hide",stop);
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>body{margin:0;pointer-events:none;overflow:hidden}
      body:before,body:after{content:"";position:fixed;inset:0;border-radius:12px}
      body:before{border:3px solid #45bbff;box-shadow:inset 0 0 10px 2px #008cffcc,inset 0 0 28px 1px #1468ff8a}
      body:after{border:2px solid #b7eeff;box-shadow:inset 0 0 24px 4px #30aaffad;opacity:.6}
      @media(prefers-reduced-motion:no-preference){body:after{animation:pulse 2.8s ease-in-out infinite alternate}}
      @keyframes pulse{from{opacity:.24}to{opacity:.91}}</style><body></body>`;
    return {edge, ready:edge.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(html))};
  } catch (error) {
    if(!edge.isDestroyed())edge.destroy();
    throw error;
  }
}
function indicator(
  BrowserWindow,
  display,
  en,
  stop,
  canTap,
  guest,
  viewerName,
) {
  const { x, y, width } = display.workArea;
  // The self-view stop surface is a short, solid segment of the blue edge.
  // Keep a native hit target independent from the mouse-transparent glow.
  const barWidth = Math.min(guest ? 430 : 84, width);
  const bar = new BrowserWindow({
    x: x + Math.max(0, Math.round((width - barWidth) / 2)),
    y: guest ? y + 12 : (display.bounds.y ?? y),
    width: barWidth,
    height: guest ? 62 : 8,
    hasShadow: !!guest,
    thickFrame: !!guest,
    transparent: !guest,
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    movable: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: guest ? "#a0122a" : "#329eff",
    title: en ? "Stop sharing (Esc)" : "停止共享 (Esc)",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      javascript: false,
      partition: "desk-indicator",
    },
  });
  // Windows may enlarge even a frameless window to its minimum tracking
  // height. Keep the visible and clickable region on the top edge only.
  if (!guest && bar.setShape)
    bar.setShape([{ x: 0, y: 0, width: barWidth, height: 8 }]);
  bar.on("closed", stop);
  bar.on("unresponsive", stop);
  bar.on("hide", stop);
  bar.on("minimize", stop);
  bar.on("always-on-top-changed", (_e, top) => {
    if (!top) stop();
  });
  bar.webContents.on("render-process-gone", stop);
  // about:blank can commit in Chromium without will-navigate. Handle input
  // on the native bar itself so stopping never depends on a page navigation.
  bar.webContents.on("before-mouse-event", (e, k) => {
    if (k.type === "mouseDown" && k.button === "left") {
      e.preventDefault();
      stop();
    }
  });
  bar.webContents.on("before-input-event", (e, k) => {
    if (["Escape", "Enter", " "].includes(k.key)) {
      e.preventDefault();
      stop();
    }
  });
  bar.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  bar.webContents.on("will-navigate", (e) => {
    e.preventDefault();
    stop();
  });
  bar.setContentProtection(true);
  bar.setAlwaysOnTop(true, "screen-saver");
  const who = guest
    ? (en ? "Group member · " : "群成员 · ") +
      "<bdi>" +
      viewerName
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;") +
      "</bdi>"
    : en
      ? "Your phone"
      : "我的手机";
  const html = !guest
    ? `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <style>body{margin:0;height:100vh;overflow:hidden;background:linear-gradient(#bfefff,#329eff);cursor:pointer}
        body:hover{background:#75d7ff}</style><body role="button" aria-label="${en ? "Stop sharing" : "停止共享"} (Esc)"></body>`
    : '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{margin:0;background:#a0122a;color:white;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 14px;height:62px;font:600 14px system-ui;overflow:hidden}div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}small{display:block;font:500 13px system-ui;margin-top:1px}a{flex:none;color:#95132a;background:white;text-decoration:none;border-radius:9px;padding:10px 15px}</style><div>● ' +
    who +
    "<small>" +
    (canTap
      ? en
        ? "Qianji · Remote control"
        : "千机 · 远程协助中，可随时停止"
      : en
        ? "Qianji · View only"
        : "千机 · 正在共享主屏幕，仅查看") +
    '</small></div><a href="about:blank">' +
    (en ? "Stop" : "停止共享") +
    "</a>";
  return {
    bar,
    ready: bar
      .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
      .then(() => {
        if (bar.isDestroyed()) return;
        for (const event of [
          "did-start-navigation",
          "did-navigate",
          "did-navigate-in-page",
        ])
          bar.webContents.on(event, stop);
      }),
  };
}

async function frame(desktopCapturer, id, display, qualityHint=74, checkOnly=false) {
  if (display?.id !== id) throw Error("DISPLAY_UNAVAILABLE");
  const { width: w, height: h } = display.bounds;
  if (!(w > 0 && h > 0)) throw Error("DISPLAY_UNAVAILABLE");
  const scale = Math.min(1100 / w, 800 / h);
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.max(1, Math.round(scale * w)),
      height: Math.max(1, Math.round(scale * h)),
    },
    fetchWindowIcons: false,
  });
  // Never substitute the first source if the chosen display vanished.
  let image = sources.find((s) => s.display_id === String(id))?.thumbnail;
  if (!image || image.isEmpty()) throw Error("DISPLAY_UNAVAILABLE");
  const { width, height } = image.getSize();
  if (!width || !height) throw Error("DISPLAY_UNAVAILABLE");
  const ratio = Math.min(1, 1100 / width, 800 / height);
  const scaled = (n) =>
    image.resize({
      width: Math.max(1, Math.floor(width * n)),
      height: Math.max(1, Math.floor(height * n)),
      quality: "good",
    });
  const normal = ratio === 1 ? image : scaled(ratio);
  if (checkOnly) return {picture:normal};
  for (const [pic, quality] of [
    [normal, qualityHint],
    [normal, qualityHint===74 ? 56 : 48],
    [normal, 40],
    [null, 44],
  ]) {
    const jpeg = (pic || scaled(ratio * 0.55)).toJPEG(quality);
    if (jpeg.length > 3 && jpeg.length < 89998)
      return { image: jpeg.toString("base64"), picture: normal };
  }
  throw Error("FRAME_TOO_LARGE");
}

function matchesPatch(a, b, x, y) {
  const { width, height } = a.getSize(),
    other = b.getSize();
  if (width !== other.width || height !== other.height) return false;
  const spot = {
    x: Math.max(0, Math.floor(x * width) - 40),
    y: Math.max(0, Math.floor(y * height) - 32),
  };
  const rect = {
    ...spot,
    width: Math.min(80, width - spot.x),
    height: Math.min(64, height - spot.y),
  };
  const previous = a.crop(rect).toBitmap();
  return previous.length > 0 && previous.equals(b.crop(rect).toBitmap());
}
function mappedFrame(picture, display) {
  const { width, height } = picture.getSize();
  const { width: w, height: h } = display.bounds;
  // Electron scales screen thumbnails. A cropped or padded thumbnail cannot
  // safely be converted to physical pixels using normalized coordinates.
  return (
    w > 0 &&
    h > 0 &&
    width > 0 &&
    height > 0 &&
    Math.abs(width * h - height * w) <= 2 * Math.max(w, h)
  );
}

function frameInterval(state, acted) {
  if (acted) return 0;
  if (!state.expanded) return 185;
  if (state.congested) return 125;
  return state.unchanged>=8 ? 95 : 60;
}
function createDeskShare({
  window,
  installationId,
  request,
  dialog,
  screen,
  desktopCapturer,
  powerMonitor,
  BrowserWindow,
  globalShortcut,
  now = Date.now,
  blocked = () => false,
  tryTap = (fn) => fn(),
  createTap = createDeskTap,
  createGuard = createDeskGuard,
  english = false,
}) {
  let active,
    ended,
    closing,
    polling,
    timer,
    privateDepth = 0,
    registered = false,
    online = false,
    disposed = false;
  const hooks = [];
  const on = (obj, event, fn) => {
    obj.on(event, fn);
    hooks.push(() => obj.removeListener(event, fn));
  };
  const available = () =>
    !disposed &&
    !window.isDestroyed() &&
    !window.webContents.isDestroyed() &&
    !privateDepth &&
    !blocked() &&
    powerMonitor.getSystemIdleState(5) !== "locked";
  const visible = () =>
    available() && window.isVisible() && !window.isMinimized();
  const stop = (s = active, reason) => {
    if (!s || active !== s) return;
    active = null;
    if (s.escape) {
      s.escape = false;
      try { globalShortcut.unregister("Escape"); } catch { /* Continue tearing down the stream. */ }
    }
    ended = { instance: s.instance, reason: s.invoking ? "uncertain" : reason };
    clearTimeout(s.next);
    clearInterval(s.watchdog);
    s.abort.abort();
    s.control?.close();
    s.guard?.close();
    s.lastImage=undefined;
    s.frames.length = 0;
    s.pair?.abort();
    if (s.edge && !s.edge.isDestroyed()) s.edge.destroy();
    if (s.bar && !s.bar.isDestroyed()) s.bar.destroy();
    if (s.protected && !window.isDestroyed())
      window.setContentProtection(false);
    if (s.host)
      closing = request(ROOT + "stop", "POST", { host: s.host }).catch(
        () => {},
      );
  };
  const halt = () => {
    polling?.abort();
    stop();
  };
  const reset = () => {
    registered = online = false;
    clearInterval(timer);
    halt();
    ended = undefined;
  };
  for (const name of ["hide", "minimize"])
    on(window, name, () => {
      if (!active?.automatic) stop();
    });
  on(window, "unresponsive", reset);
  for (const name of ["render-process-gone", "destroyed"])
    on(window.webContents, name, reset);
  on(
    window.webContents,
    "did-start-navigation",
    (_event, details, sameDocument, mainFrame) => {
      if (
        typeof details === "object"
          ? details.isMainFrame && !details.isSameDocument
          : mainFrame && !sameDocument
      )
        reset();
    },
  );
  for (const name of [
    "suspend",
    "lock-screen",
    "shutdown",
    "user-did-resign-active",
  ])
    on(powerMonitor, name, halt);
  for (const name of [
    "display-removed",
    "display-added",
    "display-metrics-changed",
  ])
    on(screen, name, halt);
  on(window.webContents.session.cookies, "changed", (_e, cookie) => {
    if (cookie?.name === "tb_session") reset();
  });
  window.once("closed", () => {
    disposed = true;
    reset();
    for (const reset of hooks) reset();
  });
  function live(s) {
    if (active !== s) return false;
    if (
      !(s.automatic ? registered && available() : visible()) ||
      now() >= s.expires ||
      now() < s.pulse ||
      now() - s.pulse > (s.automatic ? 7000 : 4500) ||
      s.display !== screen.getPrimaryDisplay()?.id ||
      (s.control && screen.getAllDisplays().length !== 1) ||
      (s.phase === "sharing" &&
        (!s.escape || !globalShortcut.isRegistered("Escape") ||
          (s.edge && (s.edge.isDestroyed() || !s.edge.isVisible() || !s.edge.isAlwaysOnTop())) ||
          !s.bar ||
          s.bar.isDestroyed() ||
          !s.bar.isVisible() ||
          !s.bar.isAlwaysOnTop()))
    ) {
      stop(s, now() >= s.expires ? "expired" : "disconnected");
      return false;
    }
    return true;
  }
  const status = (instance) =>
    active && (!instance || active.instance === instance)
      ? {
          phase: active.phase,
          expires: active.expires,
          canTap: !!active.control,
          ...(active.automatic
            ? {
                guest: active.guest,
                viewerName: active.guest ? active.viewerName : "",
              }
            : {}),
        }
      : {
          phase: "off",
          ...(!instance ? { online: online && available() } : {}),
          ...(ended &&
          (!instance || ended.instance === instance) &&
          ended.reason
            ? { reason: ended.reason }
            : {}),
        };
  async function safe(s) {
    if (!live(s)) return false;
    if (!s.guard || !(await s.guard.safe())) {
      stop(s, "protected");
      return false;
    }
    return live(s);
  }
  async function applyTap(s, tap) {
    if (
      !s.control ||
      s.phase !== "sharing" ||
      !live(s) ||
      typeof tap.ticket !== "string" ||
      !/^[a-f0-9]{64}$/.test(tap.ticket) ||
      ![tap.x, tap.y].every((n) => Number.isFinite(n) && n >= 0.01 && n <= 0.99)
    )
      return false;
    const stored = s.frames.find((f) => f.seq === tap.seq);
    s.tapReason = "delayed";
    // Burn all offered frames before doing any work. A duplicate or delayed
    // response cannot hit the same control twice or use a pre-action picture.
    s.frames.length = 0;
    const current = () =>
      stored?.stamp &&
      live(s) &&
      now() >= stored.time &&
      now() - stored.time < 4000;
    if (!current()) return false;
    if (tap.text !== undefined && (!s.automatic || s.guest || typeof tap.text !== "string" ||
        (!tap.focused&&!tap.text.trim()) || tap.text.length > 160 ||
        /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(tap.focused===true?tap.text.replaceAll("\n",""):tap.text))) return false;
    const pointer=tap.pointer;
    if(pointer!==undefined && (!s.automatic || s.guest || !s.control.ownerPointer ||
        tap.text!==undefined || !pointer || typeof pointer!=="object"))return false;
    const prepared=pointer!==undefined ?
      await s.control.pointer(stored.stamp,tap.x,tap.y,pointer) :
      await s.control.prepare(stored.stamp,tap.x,tap.y,...(tap.text===undefined ? []:tap.focused===true?[tap.text,true]:[tap.text]));
    if (!prepared) {
      s.tapReason = "target";
      return false;
    }
    if (!current() || !(await safe(s))) return false;
    const check = await frame(
      desktopCapturer,
      s.display,
      screen.getPrimaryDisplay(), 74, true,
    );
    if (!current() || !(await safe(s))) return false;
    if (!matchesPatch(stored.picture, check.picture, tap.x, tap.y) ||
        (pointer?.kind==="drag" && !matchesPatch(stored.picture,check.picture,pointer.x,pointer.y))) {
      s.tapReason = "changed";
      return false;
    }
    // Capture can stall. Recheck the phone and both authorizations *after*
    // capture, immediately before the native foreground/element recheck.
    const requested = now();
    const result = await request(
      ROOT + "permit",
      "POST",
      { host: s.host, ticket: tap.ticket },
      s.abort.signal,
    );
    if (
      !(await safe(s)) ||
      !current() ||
      result?.ok !== true ||
      now() < requested ||
      now() - requested > 500
    )
      return false;
    s.tapReason = "changed";
    s.invoking = true;
    const done = await s.control.invoke();
    if (!done) s.invoking = false;
    if(done && s.directTouch && tap.focused===true && tap.text!==undefined && s.control.liveEdit) s.editable=true;
    if(done && s.directTouch && pointer?.kind==="click" && s.control.editable)
      s.editable = await s.control.editable();
    return done;
  }
  async function loop(s) {
    const started = now();
    try {
      if (!live(s)) return;
      const body = { host: s.host };
      let local;
      if (s.phase === "sharing") {
        const stamp = await s.control?.probe();
        if (!(await safe(s))) return;
        const time = now();
        const shot = await frame(
          desktopCapturer,
          s.display,
          screen.getPrimaryDisplay(), s.adaptive && s.congested ? 58 : 74,
        );
        if((s.directTouch || s.adaptive) && s.seq>0 && s.lastImage===shot.image) body.repeat=s.seq;
        else body.image=shot.image;
        if(s.directTouch || s.adaptive) s.lastImage=shot.image;
        if (
          stamp &&
          live(s) &&
          mappedFrame(shot.picture, screen.getPrimaryDisplay()) &&
          stamp === (await s.control.probe())
        )
          local = { stamp, time, picture: shot.picture };
        if (s.control) {
          body.captureMs = Math.max(0, Math.ceil(now() - time));
          body.tapReady = !!local && body.captureMs < 3000;
        }
        if (!(await safe(s))) return;
      }
      const answer = await request(
        ROOT + "publish",
        "POST",
        body,
        s.abort.signal,
      );
      if (!live(s)) return;
      if (typeof answer?.watching !== "boolean") return stop(s);
      if (s.phase === "sharing" && !answer.watching)
        return stop(s, "disconnected");
      if (s.automatic && answer.watching) s.pulse = now();
      if (s.phase === "sharing" && (s.control || s.adaptive)) {
        if (!Number.isSafeInteger(answer.seq) || answer.seq !== s.seq + 1)
          return stop(s);
        s.seq = answer.seq;
        s.frames = s.frames.filter((f) => s.seq - f.seq < (s.directTouch ? 20 : 3));
        if (local) s.frames.push({ ...local, seq: s.seq });
        if (s.adaptive) {
          const elapsed=now()-started;
          s.cost=s.cost===undefined?elapsed:(3*s.cost+elapsed)/4;
          if (s.cost>170) s.congested=true;
          else if (s.cost<100) s.congested=false;
          s.expanded=answer.expanded===true;
          s.unchanged=body.repeat ? (s.unchanged||0)+1 : 0;
        }
        if (answer.tap && s.control) {
          s.editable=false;
          s.tapReason = "busy";
          const acted = await tryTap(() => applyTap(s, answer.tap));
          s.frames.length = 0;
          if (!live(s)) return;
          const ack = await request(
            ROOT + "publish",
            "POST",
            {
              host: s.host,
              tapSeq: answer.tap.seq,
              ticket: answer.tap.ticket,
              tapResult: acted ? "done" : "blocked",
              ...(acted && s.editable ? {editable:true} : {}),
              ...(!acted ? { tapReason: s.tapReason } : {}),
            },
            s.abort.signal,
          );
          if (!live(s) || ack?.watching !== true) return stop(s);
          s.invoking = false;
        }
      }
      if (s.phase === "pairing" && answer.watching) {
        s.phase = "connecting";
        s.pair.abort();
        await s.pairClosed;
        if (!live(s)) return;
        if (!(await showIndicator(s))) return;
      }
      // Avoid adding a full extra second on top of capture and network time.
      // There is always only one outstanding frame and no retries of actions.
      const period=s.automatic && !s.guest && s.control?.ownerPointer ? 480 : 1000;
      // Backpressure: one capture and one upload at a time, never queue old frames.
      const delay = s.adaptive ? Math.max(4,frameInterval(s,!!answer.tap)-(now()-started))
        : s.directTouch ? Math.max(4,(answer.tap ? 0 : 90) - (now()-started))
        : Math.max(150, Math.min(period, period - (now() - started)));
      s.next = setTimeout(() => void loop(s), delay);
    } catch (error) {
      stop(
        s,
        /AUTHORITY_CHANGED_4/.test(error?.message) ? "disconnected" : "network",
      );
    }
  }
  function watch(s) {
    s.watchdog = setInterval(() => {
      try {
        live(s);
      } catch {
        stop(s);
      }
    }, 500);
  }
  async function showIndicator(s) {
    if (BrowserWindow.prototype.setIgnoreMouseEvents) {
      const light = edgeLight(BrowserWindow,screen.getPrimaryDisplay(),()=>stop(s));
      s.edge = light.edge;
      await light.ready;
      if (!live(s)) return false;
      s.edge.showInactive();
      // A frameless display-sized HWND can lose its initial topmost style
      // when Windows first maps it. Establish z-order on the visible handle.
      s.edge.setAlwaysOnTop(true, "screen-saver");
    }
    const { bar, ready } = indicator(
      BrowserWindow,
      screen.getPrimaryDisplay(),
      s.en,
      () => stop(s),
      !!s.control,
      s.guest,
      s.viewerName,
    );
    s.bar = bar;
    await ready;
    if (!live(s)) return false;
    // Register just for this share. The focused app may be a browser or an editor.
    // If Escape is already taken, never begin transmitting the screen.
    s.escape = globalShortcut.register("Escape", () => stop(s));
    if (!s.escape) { stop(s, "protected"); return false; }
    // Keep chat, account prompts and one-time codes out of screen frames.
    window.setContentProtection(true);
    s.protected = true;
    bar.showInactive();
    s.phase = "sharing";
    if (!live(s)) return false;
    try {
      s.guard = await createGuard({ bar, signal: s.abort.signal });
      if (!live(s)) {
        s.guard.close();
        return false;
      }
      return true;
    } catch {
      stop(s, "protected");
      return false;
    }
  }
  // The main process polls only after a successful authenticated registration.
  // No renderer pulse, folder selection, or open chat is required.
  async function poll() {
    if (!registered || active || polling || !available()) return;
    const turn = (polling = new AbortController());
    let s;
    try {
      if (closing) await closing;
      if (turn.signal.aborted || active || !available()) return;
      const requested = now();
      const claim = await request(
        ROOT + "poll",
        "POST",
        { installationId },
        turn.signal,
      );
      const valid =
        registered && !turn.signal.aborted && !active && available();
      if (valid) online = typeof claim?.pending === "boolean";
      if (claim?.pending !== true) return;
      if (typeof claim.host !== "string" || !/^[a-f0-9]{64}$/.test(claim.host))
        return;
      if (
        !valid ||
        typeof claim.guest !== "boolean" ||
        typeof claim.allowTap !== "boolean" ||
        !Number.isSafeInteger(claim.remainingMs) ||
        claim.remainingMs <= 0 ||
        claim.remainingMs > (claim.guest ? 1 : 7) * 86400000 ||
        (claim.guest &&
          (typeof claim.viewerName !== "string" || !safeName(claim.viewerName)))
      ) {
        await request(ROOT + "stop", "POST", { host: claim.host }).catch(
          () => {},
        );
        return;
      }
      ended = undefined;
      s = active = {
        automatic: true,
        en: english,
        display: screen.getPrimaryDisplay().id,
        guest: claim.guest,
        viewerName: claim.guest ? safeName(claim.viewerName) : "",
        host: claim.host,
        abort: new AbortController(),
        phase: "connecting",
        pulse: requested,
        expires: requested + claim.remainingMs,
        frames: [],
        seq: 0,
      };
      if (!live(s)) return;
      watch(s);
      if (claim.allowTap && screen.getAllDisplays().length === 1) {
        try {
          // Scope comes from the authenticated coordinator claim, never a phone gesture.
          s.control = await createTap({
            ownerDesktop: claim.guest === false,
            display: screen.getPrimaryDisplay(),
            signal: s.abort.signal,
          });
        } catch (error) {
          s.viewReason = error?.message === "TAP_SESSION" ? "session" : error?.message === "TAP_ELEVATED" ? "admin" : "unsupported";
          // A failed native capability check can only reduce permission.
        }
      }
      if (!live(s)) {
        s.control?.close();
        return;
      }
      // Recheck the viewer after helper startup, before capturing anything.
      const answer = await request(
        ROOT + "publish",
        "POST",
        {host:s.host,...(!s.guest?{adaptive:true}:{}),...(!s.control ? {allowTap:false,viewReason:s.viewReason || "displays"} :
        !s.guest && s.control.textInput === true ?
          {textInput:true,...(s.control.ownerPointer===true?{ownerPointer:true,...(s.control.directTouch ? {directTouch:true,liveEdit:s.control.liveEdit===true} : {})}:{})} : {})},
        s.abort.signal,
      );
      if (!live(s) || answer?.watching !== true) return stop(s, "disconnected");
      s.adaptive = !s.guest && answer.adaptive===true;
      s.directTouch = !!(!s.guest && s.control?.directTouch && answer.directTouch===true);
      s.pulse = now();
      if (!(await showIndicator(s))) return;
      void loop(s);
    } catch {
      if (!turn.signal.aborted) online = false;
      if (s) stop(s, "network");
    } finally {
      if (polling === turn) polling = undefined;
    }
  }
  // Backward compatibility for already-loaded older desktop pages.
  async function start(input) {
    if (active || blocked() || !visible() || !window.isFocused())
      return { phase: "unavailable" };
    const { channelId, agentId, workspaceId, instance, en } = input;
    if (
      ![channelId, agentId, workspaceId].every(
        (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,140}$/.test(v),
      )
    )
      return { phase: "unavailable" };
    polling?.abort();
    ended = undefined;
    const s = (active = {
      instance,
      en: en === true,
      display: screen.getPrimaryDisplay().id,
      phase: "confirm",
      abort: new AbortController(),
      pulse: now(),
      expires: now() + MAX_AGE,
      frames: [],
      seq: 0,
    });
    try {
      if (!live(s)) return { phase: "off" };
      watch(s);
      const tap = input.allowTap === true;
      const decision = await dialog.showMessageBox(window, {
        title: tap
          ? s.en
            ? "Qianji · Phone controls"
            : "千机 · 手机点按"
          : s.en
            ? "Qianji · Read-only preview"
            : "千机 · 只读桌面预览",
        message: s.en
          ? "Share this computer’s primary display with your phone?"
          : "允许本人的手机预览当前主显示器吗？",
        detail: tap
          ? s.en
            ? "Only pair your phone. Your full display, including notifications, is relayed through your Qianji server for up to 5 minutes. Taps activate real foreground buttons or links. Supported apps include Chrome, Edge, Firefox, Brave, Opera, Vivaldi, Notepad, Calculator, Paint, Office and WPS. Qianji, system dialogs and typing are excluded. Hide sensitive windows first. Press Esc to disconnect."
            : "仅配对本人手机。整个主屏幕（包括弹窗和通知）将经千机服务器传输，最长 5 分钟。手机点按会执行真实操作。\n支持 Chrome、Edge、Firefox、Brave、Opera、Vivaldi、记事本、计算器、画图、Office 和 WPS 的前台可识别按钮及链接。不支持千机自身、系统授权窗口或键盘输入。请关闭敏感窗口，按 Esc 即可结束。"
          : s.en
            ? "Only your account can pair. The complete display, including notifications, will be sent through your Qianji server for up to 5 minutes. Hide private information. No remote input. Press Esc to stop sharing."
            : "仅限本人账号配对，最长 5 分钟。整个主屏幕（包括弹窗、通知）会经千机服务器传输，请先关闭敏感内容。仅可查看，不能远程操作。按 Esc 即可结束。",
        type: "question",
        buttons: tap
          ? s.en
            ? ["Cancel", "Allow pairing and taps"]
            : ["取消", "允许配对和点按"]
          : s.en
            ? ["Cancel", "Pair phone"]
            : ["取消", "开始配对"],
        cancelId: 0,
        defaultId: 0,
        signal: s.abort.signal,
      });
      if (!live(s) || decision.response !== 1) {
        stop(s);
        return { phase: "off" };
      }
      if (tap) {
        try {
          if (screen.getAllDisplays().length !== 1)
            throw Error("MULTIPLE_DISPLAYS");
          s.control = await createTap({
            display: screen.getPrimaryDisplay(),
            signal: s.abort.signal,
          });
        } catch (error) {
          if (!live(s)) return { phase: "off" };
          const elevated = error?.message === "TAP_ELEVATED";
          const fallback = await dialog.showMessageBox(window, {
            title: s.en ? "Read-only preview" : "只读桌面预览",
            message: s.en
              ? "Phone controls unavailable. Allow viewing only?"
              : "当前无法点按，是否仅允许查看？",
            detail: elevated
              ? s.en
                ? "Qianji is running as administrator. To use phone taps, open both Qianji and the target app normally."
                : "千机正以管理员身份运行。点按需要千机和目标应用都以普通权限运行。"
              : s.en
                ? "Phone taps require a single display and non-elevated Windows apps with accessibility support."
                : "请使用单显示器，以普通权限运行千机和支持辅助功能的目标应用。管理员窗口无法点按。",
            type: "question",
            buttons: s.en ? ["Cancel", "View only"] : ["取消", "仅允许查看"],
            cancelId: 0,
            defaultId: 0,
            signal: s.abort.signal,
          });
          if (fallback.response !== 1) {
            stop(s);
            return { phase: "off" };
          }
        }
        if (!live(s)) {
          s.control?.close();
          return { phase: "off" };
        }
      }
      // Re-pair only after fresh consent and the previous stop request.
      if (closing) await closing;
      if (!live(s)) return { phase: "off" };
      const requested = now();
      s.expires = requested + MAX_AGE;
      const auth = await request(
        ROOT + "start",
        "POST",
        {
          channelId,
          agentId,
          workspaceId,
          installationId,
          ...(s.control ? { allowTap: true } : {}),
        },
        s.abort.signal,
      );
      if (typeof auth?.host !== "string" || !/^[a-f0-9]{64}$/.test(auth.host))
        throw Error("INVALID_SESSION");
      if (active !== s) {
        void request(ROOT + "stop", "POST", { host: auth.host }).catch(
          () => {},
        );
        return { phase: "off" };
      }
      s.host = auth.host;
      if (
        !Number.isSafeInteger(auth.expires) ||
        typeof auth.code !== "string" ||
        !/^\d{8}$/.test(auth.code)
      )
        throw Error("INVALID_SESSION");
      s.expires = Math.min(
        s.expires,
        Number.isSafeInteger(auth.remainingMs)
          ? requested + auth.remainingMs
          : auth.expires,
      );
      if (!live(s)) return { phase: "off" };
      s.phase = "pairing";
      s.pair = new AbortController();
      s.pairClosed = dialog
        .showMessageBox(window, {
          title: s.en ? "Qianji · Pair phone" : "千机 · 手机配对",
          message: auth.code.slice(0, 4) + "  " + auth.code.slice(4),
          detail: s.en
            ? "Enter this code on your phone in Desktop preview. Do not send the code to anyone. Preview starts after pairing."
            : "在本人手机的桌面预览中输入上方配对码。不要将配对码发送给他人。配对成功后才开始预览。",
          buttons: [s.en ? "Cancel pairing" : "取消配对"],
          cancelId: 0,
          defaultId: 0,
          signal: s.pair.signal,
        })
        .then(
          () => {
            if (!s.pair.signal.aborted) stop(s);
          },
          () => stop(s),
        );
      void loop(s);
      return status(instance);
    } catch {
      stop(s);
      return { phase: "unavailable" };
    }
  }
  const perform = (action, input) => {
    if (action === "status") return status();
    if (action === "stop" && !input?.instance) {
      halt();
      return status();
    }
    const id = input?.instance;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
      throw Error("Invalid view");
    if (action === "start") return start(input);
    if (action === "stop") {
      if (active?.instance === id) stop();
      return { phase: "off" };
    }
    if (action === "pulse") {
      if (active?.instance === id && live(active)) active.pulse = now();
      return status(id);
    }
    throw Error("Invalid preview action");
  };
  perform.stop = halt;
  perform.registered = () => {
    if (disposed || registered) return;
    registered = true;
    timer = setInterval(() => void poll(), POLL_INTERVAL);
    void poll();
  };
  perform.protect = async (fn) => {
    privateDepth++;
    try {
      halt();
      return await fn();
    } finally {
      privateDepth--;
    }
  };
  return perform;
}
module.exports = { createDeskShare, edgeLight, frameInterval };
