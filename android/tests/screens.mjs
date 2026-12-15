import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { strict as assert } from "node:assert";
import { demo } from "./demo.mjs";

const { server, actions, setImage, dark } = demo();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const folder = "docs/android";
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (err) => {
    console.error(err.message);
    errors.push(err);
  });
  const url = "http://127.0.0.1:" + server.address().port;
  await page.route("**/*", (r) =>
    r
      .request()
      .url()
      .startsWith(url + "/")
      ? r.continue()
      : r.abort(),
  );
  const snap = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
    );
    await page.screenshot({
      path: folder + "/" + name + ".png",
      animations: "disabled",
    });
  };
  await page.goto(url);
  await page.locator(".conversation").first().waitFor();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--phone-link")
        .trim() === "#1864d6",
  );
  await snap("messages");
  await page.locator(".conversation").first().tap();
  await page.locator(".message").last().waitFor();
  await snap("group");
  await page.locator(".message .avatar").last().tap();
  await page.getByText("相册手势优化", { exact: true }).first().waitFor();
  await snap("agent");
  const controls = page.locator(".wk-head > button");
  const backBox = await controls.last().boundingBox();
  const refreshBox = await controls.first().boundingBox();
  assert.ok(backBox.x + backBox.width < refreshBox.x);
  await page.locator(".wk-approval-entry").tap();
  await page.locator("#wk-approval-note").waitFor();
  await snap("approvals");
  await page.locator(".wk-tabs button").nth(1).tap();
  await page.getByText("保留双击还原", { exact: false }).first().waitFor();
  // Draw a fictional preview on a blank canvas, never capture a live computer.
  setImage(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 960;
      c.height = 540;
      const g = c.getContext("2d");
      g.fillStyle = "#293a62";
      g.fillRect(0, 0, 960, 540);
      g.fillStyle = "#fafcff";
      g.fillRect(84, 50, 792, 440);
      g.fillStyle = "#1c365a";
      g.font = "bold 27px sans-serif";
      g.fillText("拾光相册   /   夏日旅行", 125, 111);
      for (let i = 0; i < 3; i++) {
        const x = 125 + i * 245;
        g.fillStyle = ["#91c9dc", "#c6bbe0", "#ffcc99"][i];
        g.fillRect(x, 148, 222, 285);
        g.fillStyle = "#fff7e1";
        g.beginPath();
        g.arc(x + 145, 218, 35, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = ["#296971", "#625589", "#ad6455"][i];
        g.beginPath();
        g.moveTo(x, 345);
        g.lineTo(x + 93, 248 + i * 20);
        g.lineTo(x + 222, 366 - i * 24);
        g.lineTo(x + 222, 433);
        g.lineTo(x, 433);
        g.fill();
      }
      return c.toDataURL("image/jpeg", 0.86).split(",")[1];
    }),
  );
  await page.locator(".wk-tabs button").nth(2).tap();
  const screen = page.locator(".desk-stage");
  await screen.locator("img").waitFor();
  await snap("desktop");
  await page.locator(".phone-desk summary").tap();
  await page.locator(".phone-desk select").selectOption("yu");
  await page.locator(".phone-desk input[type=number]").fill("30");
  await page.locator(".phone-desk form button").first().tap();
  await page.locator(".phone-desk output").waitFor();
  assert.ok(
    actions.some(
      (a) =>
        a.path.endsWith("/invite") && a.memberId === "yu" && a.minutes === 30,
    ),
  );
  await page.locator(".phone-desk summary").tap();
  assert.equal(
    actions.some((a) => a.path.endsWith("/tap")),
    false,
  );
  await screen.tap();
  await page.locator(".desk-stage.expanded").waitFor();
  await page.waitForTimeout(400);
  await screen.tap();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "远程输入",
  );
  await page.keyboard.insertText("相册");
  await page.waitForTimeout(450);
  assert.ok(actions.some((a) => a.text === "相册" && a.focusSeq));
  // Run touchscreen events only on the local fixture. A pan must not also click the PC.
  async function gesture(from, to, hold = 0) {
    await screen.evaluate(
      async (el, { from, to, hold }) => {
        function emit(type, points) {
          const touches = points.map(
            ([clientX, clientY], identifier) =>
              new Touch({ target: el, clientX, clientY, identifier }),
          );
          el.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: type === "touchend" ? [] : touches,
              changedTouches: touches,
            }),
          );
        }
        emit("touchstart", from);
        if (hold) await new Promise((done) => setTimeout(done, hold));
        emit("touchmove", to);
        emit("touchend", to);
      },
      { from, to, hold },
    );
    await page.waitForTimeout(350);
  }
  const lastGesture = () =>
    actions.filter((a) => a.pointer).at(-1)?.pointer.kind;
  await gesture([[122, 402]], [[205, 420]]);
  assert.equal(lastGesture(), "move");
  await gesture([[122, 402]], [[216, 450]], 380);
  assert.equal(lastGesture(), "drag");
  await gesture(
    [
      [128, 409],
      [230, 409],
    ],
    [
      [128, 451],
      [230, 451],
    ],
  );
  assert.equal(lastGesture(), "wheel");
  const count = actions.length;
  await gesture(
    [
      [144, 425],
      [244, 425],
    ],
    [
      [94, 425],
      [294, 425],
    ],
  );
  await gesture([[150, 425]], [[170, 450]]);
  assert.match(
    await screen.locator("img").evaluate((img) => img.style.transform),
    /translate\(20px, 25px\) scale\(2\)/,
  );
  assert.equal(actions.length, count);
  const back = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event("qianji-back", { cancelable: true })),
    );
  await back();
  await page.locator(".desk-stage.expanded").waitFor({ state: "hidden" });
  await page.evaluate(() => window.dispatchEvent(new Event("qianji-pause")));
  await screen.waitFor({ state: "hidden" });
  await back();
  await page.locator(".work").waitFor({ state: "hidden" });
  assert.ok(actions.some((a) => a.path.endsWith("/stop")));
  await back();
  await page.locator(".conversation").first().waitFor();
  dark();
  await page.reload();
  await page.locator(".conversation").first().waitFor();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--bg")
        .trim() === "#111925",
  );
  await snap("dark");
  await page.setViewportSize({ width: 320, height: 680 });
  await page.locator(".conversation").first().tap();
  await page.locator(".message").last().waitFor();
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
  );
  assert.deepEqual(errors, []);
  console.log(
    "Android UI: messages, group, profile, memory, desktop, input, background disconnect, dark mode, narrow screen passed.",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
