import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
const dir = await mkdtemp(resolve(".cache/desktop-test-"));
let application;
try {
  const env = {
    ...process.env,
    TB_DESKTOP_TEST: "1",
    TB_DESKTOP_DATA_DIR: dir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.TB_DESKTOP_URL;
  application = await electron.launch({
    ...(process.env.TB_PACKAGED_EXECUTABLE
      ? { executablePath: process.env.TB_PACKAGED_EXECUTABLE, args: [] }
      : { args: [resolve("desktop/main.cjs")] }),
    env,
    timeout: 20000,
  });
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The actual desktop login must match the public account flow, without server setup.
  await page.locator(".auth-card").waitFor();
  assert.equal(await page.locator(".auth-connection").count(), 0);
  assert.equal(await page.getByText("服务器连接", { exact: true }).count(), 0);
  const brand = await page.locator(".auth-brand").boundingBox();
  const card = await page.locator(".auth-card").boundingBox();
  assert.ok(
    brand &&
      card &&
      Math.abs(brand.x + brand.width / 2 - card.x - card.width / 2) < 2,
  );
  const { version: appVersion } = JSON.parse(
    await readFile("package.json", "utf8"),
  );
  const uiDir = `docs/screenshots/${appVersion}/${process.env.TB_PACKAGED_EXECUTABLE ? "native" : "dev"}`;
  await mkdir(uiDir, { recursive: true });
  await captureVisible(page, "login");
  const origin = new URL(page.url()).origin;
  await page.request.post(origin + "/api/setup", {
    headers: { Origin: origin, "X-TB-Request": "1" },
    data: {
      name: "lin@example.invalid",
      password: randomBytes(6).toString("hex"),
    },
  });
  await page.reload();
  await page
    .getByRole("heading", { name: "千机项目群", exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  const settings = await application.evaluate(({ BrowserWindow }) => {
    const p =
      BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return {
      sandbox: p.sandbox,
      contextIsolation: p.contextIsolation,
      nodeIntegration: p.nodeIntegration,
    };
  });
  assert.deepEqual(settings, {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  });
  await page
    .getByRole("textbox", { name: "消息输入框" })
    .fill("我们在这里整理这次活动的资料。");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await page
    .locator(".message-text")
    .filter({ hasText: "我们在这里整理这次活动的资料。" })
    .waitFor();
  await page.reload();
  await page
    .getByRole("heading", { name: "千机项目群", exact: true })
    .waitFor();
  await page
    .locator(".message-text")
    .filter({ hasText: "我们在这里整理这次活动的资料。" })
    .waitFor();
  const originalOrigin = new URL(page.url()).origin;
  // Native folder selection and approval UI use an isolated fixture directory, never a real project.
  const fixtureFolder = join(dir, "活动资料");
  await mkdir(fixtureFolder);
  await application.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, fixtureFolder);
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page.locator('[data-setting="devices"]').waitFor();
  await captureVisible(page, "settings");
  await page
    .getByRole("button", {
      name: "电脑与文件夹 登录设备、文件读写与运行命令",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "添加文件夹", exact: true }).click();
  await page.getByRole("button", { name: /Codex.*未授权/ }).click();
  await page.getByRole("switch", { name: /读取文件/ }).check();
  await page.getByRole("switch", { name: /编辑文件/ }).check();
  await page
    .getByRole("button", { name: "保存并申请授权", exact: true })
    .click();
  await page.getByRole("button", { name: "批准权限", exact: true }).click();
  const status = page.locator(".access-heading .access-status");
  await status.filter({ hasText: "已授权" }).waitFor();
  await page.getByRole("button", { name: "关闭详情", exact: true }).click();
  await page.locator('[data-setting="software"]').click();
  await page
    .locator(".software-scope")
    .getByRole("button", { name: /Codex.*未开启/ })
    .click();
  await page.getByRole("switch", { name: /操作浏览器与软件/ }).check();
  await page
    .getByRole("button", { name: "保存并申请授权", exact: true })
    .click();
  const review = page
    .locator('.computer-access[data-reviewing="true"] .grant-review')
    .filter({ hasText: "Codex" });
  await review
    .locator(".grant-requested")
    .filter({ hasText: "操作浏览器与软件" })
    .waitFor();
  await captureVisible(page, "review");
  await review.getByRole("button", { name: "批准权限", exact: true }).click();
  await status.filter({ hasText: "已开启" }).waitFor();
  await page.getByRole("button", { name: "关闭详情", exact: true }).click();
  await page.locator('[data-setting="devices"]').click();
  await page
    .locator(".access-list")
    .getByRole("button", { name: /活动资料/ })
    .click();
  await page.getByRole("button", { name: /Codex.*已授权/ }).click();
  for (const label of [/读取文件/, /编辑文件/, /操作浏览器与软件/])
    assert.equal(
      await page.getByRole("switch", { name: label }).isChecked(),
      true,
    );
  assert.equal(
    await page.getByRole("switch", { name: /运行命令/ }).isChecked(),
    false,
  );
  // Exercise the explicit confirmation in this isolated Electron fixture only.
  await page.evaluate(() => {
    window.confirm = (message) =>
      message ===
      "撤销此智能体在这个文件夹的全部权限？相关私信、群聊的审批和转交设置也会重置。";
  });
  await page.getByRole("button", { name: "撤销全部权限", exact: true }).click();
  await status.filter({ hasText: "未授权" }).waitFor();
  assert.equal(
    await page.getByRole("switch", { name: /操作浏览器与软件/ }).isChecked(),
    false,
  );
  async function captureVisible(windowPage, name) {
    await windowPage.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        Array.from(document.images)
          .filter((img) => img.getBoundingClientRect().width > 0)
          .map((img) => img.decode()),
      );
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
    });
    const bitmap = await application.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      let image;
      for (let i = 0; i < 3; i++) {
        wc.invalidate();
        await new Promise((done) => setTimeout(done, 180));
        image = await wc.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true,
        });
      }
      return image.toPNG().toString("base64");
    });
    await writeFile(uiDir + "/" + name + ".png", Buffer.from(bitmap, "base64"));
  }
  await captureVisible(page, "revoked");
  await page.reload();
  await page.getByRole("button", { name: "消息", exact: true }).first().click();
  await application.close();
  application = await electron.launch({
    ...(process.env.TB_PACKAGED_EXECUTABLE
      ? { executablePath: process.env.TB_PACKAGED_EXECUTABLE, args: [] }
      : { args: [resolve("desktop/main.cjs")] }),
    env,
    timeout: 20000,
  });
  const reopened = await application.firstWindow();
  reopened.on("pageerror", (error) => errors.push(error.message));
  await reopened
    .getByRole("heading", { name: "千机项目群", exact: true })
    .waitFor();
  assert.equal(new URL(reopened.url()).origin, originalOrigin);
  await reopened
    .locator(".message-text")
    .filter({ hasText: "我们在这里整理这次活动的资料。" })
    .waitFor();
  await reopened
    .getByText("已连接", { exact: true })
    .first()
    .waitFor({ timeout: 10000 });
  await captureVisible(reopened, "reopen");
  assert.equal(
    await reopened.evaluate(
      () => document.documentElement.scrollHeight <= innerHeight,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  await mkdir("docs/evidence", { recursive: true });
  const version = await application.evaluate(() => process.versions.electron);
  await writeFile(
    process.env.TB_PACKAGED_EXECUTABLE
      ? "docs/evidence/desktop-packaged-tests.json"
      : "docs/evidence/desktop-tests.json",
    JSON.stringify(
      {
        passed: true,
        capturedAt: new Date().toISOString(),
        electron: version,
        platform: process.platform,
        packagedExecutable: !!process.env.TB_PACKAGED_EXECUTABLE,
        scope: "actual_electron_isolated_fixture_profile",
        checks: [
          "embedded_coordinator",
          "account_setup",
          "message_persistence_after_reload",
          "origin_and_session_after_full_restart",
          "renderer_sandbox",
          "node_disabled",
          "context_isolation",
          "native_folder_selection_and_per_agent_read_write_approval_revocation",
        ],
        windows11Verified: false,
        signedInstallerVerified: false,
      },
      null,
      2,
    ),
  );
  console.log("Desktop standalone smoke verification passed");
} finally {
  await application?.close();
  await rm(dir, { recursive: true, force: true });
}
