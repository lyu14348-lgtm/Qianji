import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import badges from "../desktop/badges.cjs";

test("taskbar and tray repaint, clear on logout and never reveal the window", () => {
  const window = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
  });
  const icon = { resize: () => ({ toBitmap: () => Buffer.alloc(4096, 64) }) };
  let overlay, tooltip, image;
  window.setOverlayIcon = (value) => (overlay = value);
  const tray = {
    setToolTip: (v) => (tooltip = v),
    setImage: (v) => (image = v),
  };
  const update = badges.desktopBadges({
    window,
    tray,
    icon,
    name: "千机",
    nativeImage: { createFromBitmap: (p) => p },
  });
  assert.equal(overlay, null);
  const shapes = new Set();
  for (const n of [1, 8, 10, 21, 99, 100]) {
    update(n);
    assert.equal(tooltip, "千机 · " + n + " 条未读");
    assert.equal(overlay.length, 4096);
    assert.notDeepEqual(overlay, image);
    shapes.add(overlay.toString("hex"));
  }
  assert.equal(shapes.size, 6);
  update(101);
  assert.equal(shapes.has(overlay.toString("hex")), true);
  update(-1);
  update(NaN);
  update("1");
  assert.equal(tooltip, "千机 · 101 条未读");
  overlay = null;
  window.emit("restore");
  assert.ok(overlay);
  window.webContents.emit(
    "did-start-navigation",
    {},
    { isMainFrame: true, isSameDocument: false },
  );
  assert.equal(overlay, null);
  assert.equal(image, icon);
  assert.equal(tooltip, "千机");
});
test("duplicate launches cannot steal focus from minimized, hidden or inactive desktops", () => {
  for (const [visible, minimized] of [
    [false, false],
    [true, true],
    [true, false],
  ]) {
    const win = {
      isVisible: () => visible,
      isMinimized: () => minimized,
      isFocused: () => false,
      isDestroyed: () => false,
    };
    assert.equal(badges.shouldReveal(win, {}), false);
    assert.equal(badges.shouldReveal(win, { explicitOpen: true }), true);
  }
});
