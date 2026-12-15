// Electron uses premultiplied BGRA on Windows. Draw at 32px, so neither
// badge depends on installed fonts, a renderer, or a network image.
const glyphs = [
  "75557",
  "26227",
  "71747",
  "71717",
  "55711",
  "74717",
  "74757",
  "71111",
  "75757",
  "75717",
  "02720",
];
function badgePixels(count, base) {
  const pixels = base ? Buffer.from(base) : Buffer.alloc(32 * 32 * 4);
  const radius = base ? 9 : 16;
  const center = 32 - radius;
  function pixel(x, y, color) {
    if (x >= 0 && x < 32 && y >= 0 && y < 32)
      pixels.writeUInt32LE(color, (y * 32 + x) * 4);
  }
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const d = Math.hypot(x + 0.5 - center, y + 0.5 - center);
      if (d <= radius) pixel(x, y, 0xffdf294b);
      else if (base && d <= radius + 1.5) pixel(x, y, 0xffffffff);
    }
  const label = count > 99 ? "99+" : String(count);
  const scale = base ? (count < 10 ? 2 : 1) : label.length === 3 ? 2 : 3;
  const left = center - Math.floor(((label.length * 4 - 1) * scale) / 2);
  const top = center - Math.floor((5 * scale) / 2);
  for (let i = 0; i < label.length; i++) {
    const glyph = glyphs[label[i] === "+" ? 10 : Number(label[i])];
    for (let y = 0; y < 5 * scale; y++)
      for (let x = 0; x < 3 * scale; x++)
        if (Number(glyph[Math.floor(y / scale)]) & (4 >> Math.floor(x / scale)))
          pixel(left + i * 4 * scale + x, top + y, 0xffffffff);
  }
  return pixels;
}

function desktopBadges({ window, tray, icon, nativeImage, name }) {
  const bitmap = icon
    .resize({ width: 32, height: 32 })
    .toBitmap({ scaleFactor: 1 });
  const make = (count, base) =>
    nativeImage.createFromBitmap(badgePixels(count, base), {
      width: 32,
      height: 32,
      scaleFactor: 1,
    });
  let last = -1;
  function update(count, force = false) {
    if (!Number.isSafeInteger(count) || count < 0 || window.isDestroyed())
      return;
    if (!force && count === last) return;
    last = count;
    const hint = count
      ? name +
        (name === "千机"
          ? " · " + count + " 条未读"
          : " · " + count + " unread")
      : name;
    tray.setToolTip(hint);
    tray.setImage(count ? make(count, bitmap) : icon);
    window.setOverlayIcon(count ? make(count) : null, hint);
  }
  const repaint = () => update(last, true);
  const clear = () => update(0);
  window.on("show", repaint);
  window.on("restore", repaint);
  window.webContents.on("did-start-navigation", (_e, details, same, main) => {
    if (
      typeof details === "object"
        ? details.isMainFrame && !details.isSameDocument
        : main && !same
    )
      clear();
  });
  window.webContents.on("render-process-gone", clear);
  clear();
  return update;
}

function shouldReveal(window, additionalData) {
  return (
    !window.isDestroyed() &&
    (additionalData?.explicitOpen === true ||
      (window.isVisible() && !window.isMinimized() && window.isFocused()))
  );
}
module.exports = { badgePixels, desktopBadges, shouldReveal };
