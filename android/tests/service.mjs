// Serve the APK UI on the same origin as a disposable instance of the real service.
import { createApplication } from "../../server/index.mjs";
import { randomBytes } from "node:crypto";
import { mkdtempDisposable } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { strict as assert } from "node:assert";
import { chromium } from "@playwright/test";
import { demo } from "./demo.mjs";

await using workspace = await mkdtempDisposable(join(tmpdir(), "qianji-android-"));
const dataDir = workspace.path;
const origin = "http://127.0.0.1:47326";
const app = createApplication({
  dataDir,
  origins: [origin],
  requireEmailVerification: false,
  localDiscovery: false,
});
const { server } = demo();
const email = "demo@example.invalid",
  password = randomBytes(6).toString("hex");
let browser;
try {
  await new Promise((ok, fail) =>
    app.server.once("error", fail).listen(47326, "127.0.0.1", ok),
  );
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const setup = await fetch(origin + "/api/setup", {
    method: "POST",
    headers: {
      Origin: origin,
      "X-TB-Request": "1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: email, password }),
  });
  assert.ok(setup.ok);
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: "zh-CN",
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    if (url.pathname.startsWith("/api/")) return r.continue();
    url.port = String(server.address().port);
    return r.fulfill({ response: await r.fetch({ url: url.href }) });
  });
  await page.goto(origin);
  await page.getByLabel("邮箱", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  const device = page.waitForRequest(
    (r) => r.url().endsWith("/api/client-devices") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "登录", exact: true }).tap();
  const registration = (await device).postDataJSON();
  assert.equal(registration.platform, "Android");
  assert.equal(registration.kind, "mobile");
  const open = () =>
    page
      .locator(".conversation")
      .filter({ hasText: "千机项目群" })
      .first()
      .tap();
  await open();
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("@");
  await page.getByRole("option", { name: "@所有人" }).tap();
  await input.press("End");
  await page.keyboard.insertText("相册手势先讨论");
  await page.getByRole("button", { name: "发送消息", exact: true }).tap();
  await page
    .locator(".message-text")
    .filter({ hasText: "相册手势先讨论" })
    .waitFor();
  await page.reload();
  await open();
  await page
    .locator(".message-text")
    .filter({ hasText: "相册手势先讨论" })
    .waitFor();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("qianji-back", { cancelable: true })),
  );
  await page.locator(".mobile-nav button").nth(1).tap();
  await page.locator(".standalone").waitFor();
  await page.locator(".mobile-nav button").nth(2).tap();
  await page.locator(".personal .profile-card").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Real isolated API passed: sign-in, Android registration, group @, send, reload, notifications, profile",
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
}
