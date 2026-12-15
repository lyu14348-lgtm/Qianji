import { test, expect } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
const password = randomBytes(6).toString("hex");
let ownerCookies: Awaited<ReturnType<BrowserContext["cookies"]>> = [];
let readerCookies: typeof ownerCookies = [];

test.describe.configure({ mode: "serial" });
test("registration: email, six-digit proof, then password without deployment fields", async ({
  page,
}) => {
  await page.route("**/api/auth/email/code", (route) =>
    route.fulfill({ json: { sent: true } }),
  );
  await page.route("**/api/auth/register/verify", (route) =>
    route.fulfill({ json: { registrationToken: "fixture-proof" } }),
  );
  await mkdir("docs/screenshots/ui-v0.16", { recursive: true });
  await page.goto("/");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const card = (await page.locator(".auth-card").boundingBox())!;
    const logo = (await page.locator(".auth-brand").boundingBox())!;
    expect(
      Math.abs(logo.x + logo.width / 2 - card.x - card.width / 2),
    ).toBeLessThan(2);
    await expect(page.locator(".auth-card h1")).toHaveCSS(
      "text-align",
      "center",
    );
    await expect(page.locator(".auth-subtitle")).toHaveCSS(
      "text-align",
      "center",
    );
    await expect(page.getByText("服务器连接", { exact: true })).toHaveCount(0);
  }
  await mkdir("docs/screenshots/ui-v0.15.4", { recursive: true });
  await page.screenshot({
    path: "docs/screenshots/ui-v0.15.4/web-login.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "忘记密码？" }).click();
  await expect(page.locator(".auth-subtitle")).toContainText("验证注册邮箱");
  await expect(page.locator(".auth-subtitle")).not.toContainText("空间将自动");
  await page.locator(".auth-back").click();
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await expect(page.getByText("初始化口令")).toHaveCount(0);
  await expect(page.getByLabel("你的姓名")).toHaveCount(0);
  await page.getByLabel("邮箱", { exact: true }).fill("new@example.invalid");
  await page.getByRole("button", { name: "获取验证码", exact: true }).click();
  const code = page.getByLabel("邮箱验证码", { exact: true });
  await expect(code).toHaveAttribute("maxlength", "6");
  await expect(page.getByLabel("密码", { exact: true })).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await code.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    expect(await page.locator("body").evaluate((el) => el.scrollWidth)).toBe(
      width,
    );
  }
  await code.fill("123456");
  await page.getByRole("button", { name: "验证并继续", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "设置登录密码" }),
  ).toBeVisible();
  await expect(code).toHaveCount(0);
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute(
    "minlength",
    "8",
  );
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute(
    "maxlength",
    "12",
  );
  await page.screenshot({
    path: "docs/screenshots/ui-v0.15/web-registration-password.png",
    fullPage: true,
  });
});
test("desktop: persistent mentions, attachments, theme, resizable panes, no fabricated agent replies", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.request.post("/api/setup", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "ui-owner@example.invalid", password },
  });
  await page.request.put("/api/account/profile", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "刘羽", language: "zh-CN", version: 0 },
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "千机项目群", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("一起，把想法变成作品", { exact: true }),
  ).toBeVisible();
  const input = page.getByRole("textbox", { name: "消息输入框" });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight <= innerHeight,
    ),
  ).toBe(true);
  await input.fill("@");
  await expect(page.getByRole("option", { name: "@所有人" })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("@所有人 ");
  await input.press("End");
  await input.pressSequentially("请在群里同步进度");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.locator(".message-text")).toHaveText(
    "@所有人 请在群里同步进度",
  );
  const progress = page.getByRole("button", { name: "3 个智能体需关注" });
  await expect(progress).toHaveAttribute("aria-expanded", "false");
  await progress.click();
  const replies = page.getByRole("list", { name: "智能体回复详情" });
  await expect(replies.getByRole("listitem")).toHaveCount(3);
  await expect(replies.getByText("等待在线电脑接入").first()).toBeVisible();
  await progress.click();
  await expect(replies).toHaveCount(0);
  await page
    .getByRole("button", { name: "@刘羽", exact: true })
    .first()
    .click();
  await expect(input).toHaveValue("@刘羽 ");
  await input.fill("这是一份接口文档");
  await page.locator("input[type=file]").setInputFiles({
    name: "接口说明.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# 接口\n消息与提及"),
  });
  await expect(page.locator(".draft-files")).toContainText("接口说明.md");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.locator(".message .file-card")).toBeVisible();
  await page.reload();
  await expect(page.locator(".message-text")).toHaveCount(2);
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page
    .getByRole("button", { name: "数据同步 消息、文件与记忆自动同步" })
    .click();
  await expect(
    page.getByRole("heading", { name: "数据同步", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "内容已同步", exact: true }),
  ).toBeVisible();
  await expect(page.getByPlaceholder("https://qianji.example.org")).toHaveCount(0);
  await expect(page.getByText("当前服务地址")).toHaveCount(0);
  await page.screenshot({ path: "docs/screenshots/ui-v0.16/sync-desktop.png" });
  await page.getByRole("button", { name: "关闭详情", exact: true }).click();
  await page.getByRole("button", { name: "外观 主题颜色、明暗模式" }).click();
  await page.getByRole("button", { name: "鸢紫", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "violet");
  await page.getByRole("button", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "violet");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page.getByRole("button", { name: "外观 主题颜色、明暗模式" }).click();
  await page.getByRole("button", { name: "浅色", exact: true }).click();
  await page.getByRole("button", { name: "海蓝", exact: true }).click();
  await page.getByRole("button", { name: "关闭详情" }).click();
  await page.getByRole("button", { name: "消息", exact: true }).first().click();
  const separator = page.getByRole("separator");
  await separator.focus();
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "320");
  await input.fill("@");
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: "docs/screenshots/desktop-mention.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
test("appearance: full themes, eight accents, three modes and persisted preferences", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("ui-owner@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page.getByRole("button", { name: "外观 主题颜色、明暗模式" }).click();
  for (const [mode, modeName] of [
    ["light", "浅色"],
    ["dark", "深色"],
    ["system", "跟随系统"],
  ]) {
    let response = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/preferences") && r.request().method() === "PUT",
    );
    await page.getByRole("button", { name: modeName, exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: modeName, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const surfaces = new Set();
    for (const [theme,name] of [["classic","经典"],["apricot","奶油杏"],["grove","松林"],["wisteria","紫藤"],["bay","海湾"],["peony","蔷薇"]]) {
      const choice=page.getByRole("button",{name,exact:true});
      const saved=page.waitForResponse(r=>r.url().endsWith("/api/preferences") && r.request().method()==="PUT");
      await choice.click();
      expect((await saved).status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      await expect(choice).toHaveAttribute("aria-pressed","true");
      surfaces.add(await page.evaluate(()=>["--bg","--surface","--rail","--text","--selected"].map(prop=>getComputedStyle(document.documentElement).getPropertyValue(prop)).join("|")));
      if ((mode==="dark" && theme==="grove") || (mode==="light" && theme==="apricot"))
        await page.getByRole("dialog",{name:"外观设置"}).screenshot({path:"docs/screenshots/appearance-"+mode+".png"});
    }
    expect(surfaces.size).toBe(6);
    for (const [accent, name] of [
      ["ocean", "海蓝"],
      ["violet", "鸢紫"],
      ["jade", "松绿"],
      ["amber", "琥珀"],
      ["lagoon", "湖青"],
      ["iris", "靛蓝"],
      ["slate", "岩灰"],
      ["rose", "玫瑰"],
    ]) {
      response = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/preferences") &&
          r.request().method() === "PUT",
      );
      await page.getByRole("button", { name, exact: true }).click();
      expect((await response).status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-accent", accent);
      await expect(
        page.getByRole("button", { name, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      if (mode === "dark" && accent === "violet")
        await page.screenshot({
          path: "docs/screenshots/dark-violet-settings.png",
          fullPage: true,
        });
    }
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await page.getByLabel("减少透明度").check();
  await expect(page.locator("html")).toHaveAttribute(
    "data-transparency",
    "reduced",
  );
  await page.getByRole("button", { name: "关闭详情" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "rose");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "peony");
  await expect(page.locator("html")).toHaveAttribute(
    "data-transparency",
    "reduced",
  );
});
test("mobile: parent-child navigation, only emoji/upload utilities, IME Enter does not send", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("ui-owner@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.locator(".mobile-nav")).toBeVisible();
  await page
    .getByRole("button", { name: /千机项目群.*从第一句|千机项目群.*这是一份/ })
    .click();
  await expect(page.locator(".mobile-nav")).toBeHidden();
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("输入法选词测试");
  await input.dispatchEvent("compositionstart");
  await input.press("Enter");
  await input.dispatchEvent("compositionend");
  await expect(input).toHaveValue(/输入法选词测试/);
  await expect(page.locator(".message-text")).toHaveCount(2);
  await expect(page.locator(".composer-tools .icon-button")).toHaveCount(2);
  await input.fill("@");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.screenshot({
    path: "docs/screenshots/mobile-mention.png",
    fullPage: true,
  });
  await input.press("Escape");
  await page.getByRole("button", { name: "返回消息列表" }).click();
  await expect(page.locator(".mobile-nav")).toBeVisible();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
});
test("lost response retries once; mentions stay in Messages and do not enter approval notifications", async ({
  page,
  browser,
}) => {
  await page.goto("/");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("ui-owner@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("断线重试验证");
  const count = await page.locator(".message-text").count();
  let once = true;
  await page.route("**/api/channels/*/messages", async (route) => {
    if (route.request().method() === "POST" && once) {
      once = false;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.getByText("有一条消息待确认")).toBeVisible();
  await page.getByRole("button", { name: "重试同一条消息" }).click();
  await expect(page.getByText("有一条消息待确认")).toBeHidden();
  await expect(page.locator(".message-text")).toHaveCount(count + 1);
  await expect(
    page.locator(".message-text").filter({ hasText: "断线重试验证" }),
  ).toHaveCount(1);
  await page.unroute("**/api/channels/*/messages");
  const state = await page.request.get("/api/state").then((r) => r.json());
  const invitation = await page.request
    .post("/api/invites", {
      headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
      data: { channels: [state.channels[0].id] },
    })
    .then((r) => r.json());
  const other = await browser.newContext({
    viewport: { width: 1000, height: 800 },
  });
  const member = await other.newPage();
  await member.goto("http://127.0.0.1:4320");
  await member.request.post("/api/invites/redeem", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "member@example.invalid", password, token: invitation.token },
  });
  await member.request.put("/api/account/profile", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "林晓", language: "zh-CN", version: 0 },
  });
  await member.reload();
  await expect(
    member.getByRole("heading", { name: "千机项目群", exact: true }),
  ).toBeVisible();
  await member
    .getByRole("button", { name: "通知", exact: true })
    .first()
    .click();
  await input.fill("@林");
  await page.getByRole("option", { name: "林晓" }).click();
  await input.pressSequentially("请检查这条通知");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(member.getByText("刘羽 在群里提到了你")).toHaveCount(0);
  const readMember = await member.request
    .get("/api/state")
    .then((r) => r.json());
  const latestMention = async () =>
    await page.request
      .get(`/api/channels/${state.channels[0].id}/messages`)
      .then((r) => r.json())
      .then((rows) =>
        rows.find((m: { body: string }) => m.body.includes("请检查这条通知")),
      );
  expect(
    (await latestMention()).reads.find(
      (r: { memberId: string }) => r.memberId === readMember.me.id,
    ).readAt,
  ).toBeNull();
  expect(readMember.me.activityUnread).toBe(0);
  expect(readMember.me.messageUnread).toBeGreaterThan(0);
  await member
    .getByRole("button", { name: "消息", exact: true })
    .first()
    .click();
  await expect(
    member.locator(".message-text").filter({ hasText: "请检查这条通知" }),
  ).toBeVisible();
  await member.bringToFront();
  await expect
    .poll(
      async () =>
        !!(await latestMention()).reads.find(
          (r: { memberId: string }) => r.memberId === readMember.me.id,
        ).readAt,
    )
    .toBeTruthy();
  await page.bringToFront();
  const mentionRow = page
    .locator(".message")
    .filter({ hasText: "请检查这条通知" });
  await expect(mentionRow.locator(".read-receipt-button")).toContainText(
    "1 已读",
  );
  await mentionRow.locator(".read-receipt-button").click();
  await expect(mentionRow.locator(".read-receipt-detail")).toContainText(
    "林晓",
  );
  await mkdir("docs/screenshots/ui-v0.17", { recursive: true });
  await page.screenshot({
    path: "docs/screenshots/ui-v0.17/read-receipts-desktop.png",
    fullPage: true,
  });
  readerCookies = await other.cookies();
  await other.close();
  await page.route("**/api/state", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "临时刷新失败" }),
    }),
  );
  await input.fill("回执成功后刷新失败");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.locator(".connection-banner")).toContainText(
    "消息已接收，刷新暂时失败",
  );
  await expect(page.locator(".outbox-status")).toHaveCount(0);
  await expect(input).toHaveValue("");
  await page.unroute("**/api/state");
  await page
    .locator(".connection-banner")
    .getByRole("button", { name: "重试" })
    .click();
  await expect(
    page.locator(".message-text").filter({ hasText: "回执成功后刷新失败" }),
  ).toHaveCount(1);
});
test("control panels: private CLI discovery/login, model selection, paired devices and task lifecycle", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("ui-owner@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page.getByRole("button", { name: "智能体 会员、模型与额度" }).click();
  const codexCard = page
    .locator(".provider-card")
    .filter({ has: page.getByRole("heading", { name: "Codex", exact: true }) });
  await expect(
    codexCard.getByRole("button", { name: "发私信 Codex" }),
  ).toBeVisible();
  await expect(codexCard.locator(".agent-config summary")).toBeVisible();
  await expect(page.locator(".agent-editor")).not.toContainText("编辑Codex");
  await page.getByRole("button", { name: "检查本机连接" }).first().click();
  await expect(page.getByText("需要登录", { exact: true })).toBeVisible();
  await page
    .getByRole("combobox", { name: "Codex模型" })
    .selectOption("balanced-ui-fixture");
  await expect(page.getByRole("combobox", { name: "Codex模型" })).toHaveValue(
    "balanced-ui-fixture",
  );
  await page.getByRole("button", { name: "连接Codex会员账号" }).click();
  await expect(page.getByText("FIXTURE-ONLY", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "打开OpenAI官方登录页" }),
  ).toHaveAttribute("href", "https://auth.openai.com/codex/device");
  await page.getByRole("button", { name: "取消本次登录" }).click();
  await expect(page.getByText("本次登录已取消。")).toBeVisible();
  await expect(page.getByText("FIXTURE-ONLY", { exact: true })).toBeHidden();
  await page.screenshot({
    path: "docs/screenshots/providers-panel-fixture.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "关闭详情" }).click();
  await page
    .getByRole("button", { name: "电脑与文件夹 登录设备、文件读写与运行命令" })
    .click();
  await page.getByRole("tab", { name: "高级设置", exact: true }).click();
  await page.getByRole("button", { name: "配对新电脑" }).click();
  await expect(
    page.getByText("在目标电脑完成配对", { exact: true }),
  ).toBeVisible();
  const code = await page.locator(".pairing-box>code").innerText();
  const paired = await page.request
    .post("/api/runner/pair", {
      data: {
        code,
        name: "家庭电脑 UI fixture",
        platform: "win32",
        release: "fixture",
      },
      headers: { Origin: "http://127.0.0.1:4320" },
    })
    .then((r) => r.json());
  await page.getByRole("button", { name: "关闭详情" }).click();
  await page
    .getByRole("button", { name: "电脑与文件夹 登录设备、文件读写与运行命令" })
    .click();
  await page.getByRole("tab", { name: "高级设置", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "家庭电脑 UI fixture" }),
  ).toBeVisible();
  const device = page
    .locator(".device-card")
    .filter({ hasText: "家庭电脑 UI fixture" });
  await device.getByRole("button", { name: "管理配对" }).click();
  await device.getByRole("button", { name: "确认撤销配对" }).click();
  await expect(device).toHaveCount(0);
  const heartbeat = await page.request.post("/api/runner/heartbeat", {
    data: { epoch: 1 },
    headers: { Authorization: "Bearer " + paired.token },
  });
  expect(heartbeat.status()).toBe(401);
  await page.getByRole("button", { name: "关闭详情" }).click();
  await page.getByRole("button", { name: "消息", exact: true }).first().click();
  await page.getByRole("button", { name: "会话信息", exact: true }).click();
  const member = page
    .locator(".group-member-actions > button:first-child")
    .first();
  await expect(member).toHaveCSS("flex-direction", "column");
  await expect(page.locator(".group-member-grid")).not.toContainText(
    "尚未连接",
  );
  await page.getByRole("button", { name: "项目任务", exact: true }).click();
  await page.getByRole("button", { name: "添加任务" }).click();
  await page.getByLabel("任务名称").fill("确认前后端接口契约");
  await page
    .getByLabel("目标与验收说明")
    .fill("字段、错误码和验收用例在群中公开确认");
  await page.getByRole("button", { name: "保存任务" }).click();
  await expect(
    page.getByText("确认前后端接口契约", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("等待执行条件", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复排队" }).click();
  await expect(page.getByText("等待执行条件", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "docs/screenshots/task-panel.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "取消任务" }).click();
  await expect(page.getByText("已取消", { exact: true })).toBeVisible();
});
test("backup settings: owner controls stay disabled until configured and fit mobile layouts", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("ui-owner@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page
    .getByRole("button", { name: "备份与恢复 加密备份与异地副本" })
    .click();
  await expect(
    page.getByRole("heading", { name: "备份与恢复", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("启用每日加密备份")).toBeDisabled();
  await page
    .getByRole("button", { name: "云端备用 已关闭", exact: true })
    .click();
  await expect(page.getByLabel("允许已配置的云端备用")).toBeDisabled();
  await page.getByRole("button", { name: "返回备份概览", exact: true }).click();
  await page.getByRole("button", { name: "备份规则说明", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "备份规则说明", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "知道了", exact: true })
    .press("Escape");
  await expect(
    page.getByRole("dialog", { name: "备份规则说明", exact: true }),
  ).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "备份与恢复", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "立即备份", exact: true }),
  ).toBeDisabled();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/backups") && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "保存备份设置" }).click();
  expect((await saved).status()).toBe(200);
  await expect(
    page.getByText("备份设置已在其他设备更新，请重新载入。"),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
  await page.screenshot({
    path: "docs/screenshots/backup-settings-fixture.png",
    fullPage: true,
  });
});

test("cloud agent status uses account snapshots and lists all supported CLI types without probing the server machine", async ({
  page,
}) => {
  let probes = 0;
  page.on("request", (r) => {
    if (/\/agent-profiles\/[^/]+\/probe$/.test(r.url())) probes++;
  });
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, version: "0.16.1", mode: "server" } }),
  );
  await page.request.post("/api/login", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "ui-owner@example.invalid", password },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page
    .getByRole("button", { name: "智能体 会员、模型与额度", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "刷新状态", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "检查本机连接", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "刷新状态", exact: true })
    .first()
    .click();
  expect(probes).toBe(0);
  await page.getByRole("button", { name: "添加智能体", exact: true }).click();
  const types = page.locator(".agent-editor select").first();
  for (const name of [
    "Claude Code",
    "Qwen Code",
    "Kimi CLI",
    "Cursor CLI",
    "DeepSeek Harness",
  ])
    await expect(types.locator("option", { hasText: name })).toHaveCount(1);
  await types.selectOption("kimi");
  await expect(page.getByLabel("启动命令名称", { exact: true })).toBeHidden();
  await page.getByText("连接设置", { exact: true }).click();
  await expect(page.getByLabel("启动命令名称", { exact: true })).toHaveValue(
    "kimi",
  );
  await page.screenshot({
    path: "docs/screenshots/ui-v0.16/provider-catalog.png",
  });
});

test("consumer notification detail keeps back at top left, folds technical data and marks all read without deciding", async ({
  page,
}) => {
  let read = false;
  let bulkReads = 0,
    decisions = 0;
  const notice = {
    key: "operation:fixture",
    type: "operation",
    status: "denied",
    resolved: true,
    sender_name: "Codex",
    body: "MCP",
    channel_id: "fixture",
    sender_id: "agent-codex",
    is_read: 0,
    created: new Date().toISOString(),
    device_name: "Fixture PC",
    workspace_name: "Fixture project",
    summary: {
      program: "fixture.exe",
      args: ["--stdio"],
      cwd: "D:\\Fixture",
      mcp: {
        method: "tools/call",
        params: { name: "fixture_echo", arguments: { text: "safe test" } },
      },
    },
  };
  await page.route("**/api/notification-history?*", (route) =>
    route.fulfill({
      json: {
        items:
          read && route.request().url().includes("filter=unread")
            ? []
            : [{ ...notice, is_read: read ? 1 : 0 }],
        next: null,
        unread: read ? 0 : 1,
      },
    }),
  );
  await page.route("**/api/notification-history/read", (route) => {
    read = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/notification-history/read-all", (route) => {
    bulkReads++;
    read = true;
    return route.fulfill({ json: { ok: true, marked: 1, unread: 0 } });
  });
  page.on("request", (r) => {
    if (r.url().includes("/decision") && r.method() === "POST") decisions++;
  });
  // The serial fixture owner is initialized by the registration/login scenarios.
  await page.request.post("/api/login", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "ui-owner@example.invalid", password },
  });
  const appearance = (await (await page.request.get("/api/state")).json())
    .appearance;
  await page.request.put("/api/preferences", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { ...appearance, mode: "dark", accent: "ocean" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "通知", exact: true }).first().click();
  await page.getByRole("button", { name: "全部标为已读", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已全部标为已读");
  expect(bulkReads).toBe(1);
  expect(decisions).toBe(0);
  await expect(
    page.getByRole("button", { name: "全部标为已读", exact: true }),
  ).toBeDisabled();
  const icon = (await page
    .locator(".notification-row > .notice-symbol")
    .boundingBox())!;
  expect(icon.width).toBe(44);
  expect(icon.height).toBe(44);
  await expect(page.locator(".notice-history .notification-row")).toContainText(
    "浏览器与软件操作",
  );
  await page.locator(".notice-history .notification-row").click();
  await expect(page.getByText("fixture_echo", { exact: false })).toBeHidden();
  await mkdir("docs/screenshots/ui-v0.21.1", { recursive: true });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const back = (await page
      .getByRole("button", { name: "返回通知", exact: true })
      .boundingBox())!;
    const nav = (await page.locator(".notice-detail-nav").boundingBox())!;
    expect(Math.abs(back.x - nav.x)).toBeLessThan(2);
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `docs/screenshots/ui-v0.21.1/detail-${width}.png`,
      fullPage: true,
    });
  }
  await page.getByText("技术详情", { exact: true }).click();
  await expect(page.locator(".notice-technical")).toContainText("fixture_echo");
  await page.getByRole("button", { name: "返回通知", exact: true }).click();
  await expect(page.locator(".notice-history .notification-row")).toHaveCount(
    1,
  );
  await page.getByRole("tab", { name: "未读通知", exact: true }).click();
  await expect(page.locator(".notice-history")).toContainText("没有未读通知");
  await page.getByRole("tab", { name: "全部通知", exact: true }).click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);
    await mkdir("docs/screenshots/ui-v0.21.1", { recursive: true });
    await page.screenshot({
      path: "docs/screenshots/ui-v0.21.1/notifications-" + width + ".png",
      fullPage: true,
    });
  }
});
test("start a private agent chat without a conversation name on desktop and mobile", async ({
  page,
}) => {
  await page.request.post("/api/login", {
    headers: { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" },
    data: { name: "ui-owner@example.invalid", password },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page
    .locator(".segmented")
    .getByRole("button", { name: "私信", exact: true })
    .click();
  await expect(page.getByLabel("会话名称", { exact: true })).toHaveCount(0);
  await page
    .locator(".member-select label")
    .filter({ hasText: "Codex" })
    .getByRole("checkbox")
    .check();
  await page.getByRole("button", { name: "创建会话", exact: true }).click();
  await expect(page.locator(".chat-header")).toContainText("Codex");
  await mkdir("docs/screenshots/ui-v0.21", { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);
    await expect(
      page.getByRole("textbox", { name: "消息输入框" }),
    ).toBeVisible();
    await page.screenshot({
      path: "docs/screenshots/ui-v0.21/private-chat-" + width + ".png",
    });
  }
  ownerCookies = await page.context().cookies();
});

test("computer access has a folder-agent-permission hierarchy and never grants access just by opening it", async ({
  page,
}) => {
  await page.context().addCookies(ownerCookies);
  const state = await (await page.request.get("/api/state")).json();
  const group = state.channels.find(
    (c: { kind: string }) => c.kind === "group",
  );
  let submitted: unknown = null,
    decisions = 0;
  const workspace = {
    id: "fixture-folder",
    name: "设计素材",
    path: "D:\\Projects\\Design",
    device_name: "我的电脑",
    active: 1,
    online: true,
    canManage: true,
    channel_id: group.id,
    grants: [],
    agents: [
      { id: "agent-codex", name: "Codex" },
      { id: "agent-qoder", name: "Qoder" },
    ],
    events: [],
  };
  await page.route("**/api/computer/workspaces", (r) =>
    r.fulfill({ json: [workspace] }),
  );
  await page.route("**/api/computer/pending", (r) =>
    r.fulfill({ json: { grants: [], operations: [] } }),
  );
  await page.route(
    "**/api/computer/workspaces/fixture-folder/grants/agent-codex",
    (r) => {
      submitted = r.request().postDataJSON();
      return r.fulfill({ json: { ok: true } });
    },
  );
  page.on("request", (r) => {
    if (r.url().includes("/decision") && r.method() === "POST") decisions++;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await mkdir("docs/screenshots/ui-v0.21.4", { recursive: true });
  await page.screenshot({
    path: "docs/screenshots/ui-v0.21.4/01-settings.png",
  });
  await page.getByRole("button", { name: /电脑与文件夹/ }).click();
  await expect(
    page.getByRole("tab", { name: "文件夹权限", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("设计素材", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "浏览器与软件权限在哪里？", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "浏览器与软件权限在哪里？" }),
  ).toContainText("操作浏览器与软件");
  await page.getByRole("button", { name: "关闭说明", exact: true }).click();
  await mkdir("docs/screenshots/ui-v0.21.4", { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `docs/screenshots/ui-v0.21.4/02-folders-${width}.png`,
    });
  }
  await page.getByRole("button", { name: /设计素材.*我的电脑/ }).click();
  await page
    .locator(".access-list")
    .getByRole("button", { name: /Codex/ })
    .click();
  const software = page.getByRole("switch", { name: /操作浏览器与软件/ });
  await expect(software).not.toBeChecked();
  expect(submitted).toBeNull();
  expect(decisions).toBe(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(software).toBeVisible();
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);
    await page.screenshot({
      path: `docs/screenshots/ui-v0.21.4/03-permissions-${width}.png`,
    });
  }
  await software.check();
  await page
    .getByRole("button", { name: "保存并申请授权", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("权限申请已提交");
  expect(submitted).toEqual({
    version: 0,
    rights: {
      read: false,
      write: false,
      execute: false,
      mcp: true,
      autoApprove: false,
    },
  });
  expect(decisions).toBe(0);
});

test("MCP shortcut scopes requests, preserves other rights and requires an explicit approval", async ({
  page,
}) => {
  await page.context().addCookies(ownerCookies);
  const state = await (await page.request.get("/api/state")).json();
  const channel_id = state.channels.find(
    (c: { kind: string }) => c.kind === "group",
  ).id;
  const grant = {
    id: "grant-one",
    agent_id: "agent-codex",
    version: 4,
    state: "approved",
    rights: { read: true, write: false, execute: false, mcp: false },
  };
  const folder = {
    id: "home",
    channel_id,
    name: "设计素材",
    device_name: "家庭电脑",
    path: "D:\\Design",
    online: true,
    canManage: true,
    active: 1,
    agents: [
      { id: "agent-codex", name: "Codex" },
      { id: "agent-antigravity", name: "Antigravity" },
      { id: "agent-qoder", name: "Qoder" },
    ],
    grants: [grant],
    events: [],
  };
  const other = {
    ...folder,
    id: "office",
    device_name: "办公电脑",
    online: false,
    canManage: false,
    grants: [
      { ...grant, id: "grant-two", rights: { ...grant.rights, mcp: true } },
    ],
  };
  let changes = 0,
    decisions = 0;
  await page.route("**/api/computer/workspaces", (r) =>
    r.fulfill({ json: [folder, other] }),
  );
  await page.route("**/api/computer/pending", (r) => {
    const record = {
      ...grant,
      workspace_id: folder.id,
      workspace_name: folder.name,
      path: folder.path,
      device_name: folder.device_name,
      agent_name: "Codex",
    };
    return r.fulfill({
      json: {
        operations: [],
        grants: [
          {
            ...record,
            id: "different",
            workspace_id: "office",
            device_name: "办公电脑",
          },
          ...(grant.state === "pending" ? [record] : []),
        ],
      },
    });
  });
  await page.route(
    "**/api/computer/workspaces/home/grants/agent-codex",
    (r) => {
      const body = r.request().postDataJSON();
      expect(body).toEqual({
        version: grant.version,
        rights: { ...grant.rights, mcp: !grant.rights.mcp, autoApprove: false },
      });
      changes++;
      grant.rights = body.rights;
      grant.state = "pending";
      grant.version++;
      return r.fulfill({ json: { ok: true, id: grant.id } });
    },
  );
  await page.route("**/api/computer/grants/*/decision", (r) => {
    expect(r.request().url()).toContain("/grant-one/decision");
    expect(r.request().postDataJSON()).toEqual({
      version: grant.version,
      decision: "approve",
    });
    decisions++;
    grant.state = "approved";
    grant.version++;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  const entry = page.locator('[data-setting="software"]');
  await expect(entry).toBeInViewport();
  expect(
    (await entry.locator(".setting-symbol").boundingBox())!.width,
  ).toBeLessThan(50);
  await entry.click();
  const groups = page.locator(".software-scope");
  const first = groups.first().getByRole("button", { name: /Codex/ });
  await expect(first).toContainText("未开启");
  await expect(groups.last()).toContainText("离线");
  await expect(
    groups.last().getByRole("button", { name: /Codex/ }),
  ).toContainText("已开启");
  const capture = async (name: string) =>
    page.screenshot({ path: "docs/screenshots/ui-v0.21.4/" + name + ".png" });
  await capture("04-software");
  await groups.last().getByRole("button", { name: /Codex/ }).click();
  const mcp = page.getByRole("switch", { name: /操作浏览器与软件/ });
  await expect(mcp).toBeDisabled();
  await page.getByRole("button", { name: "返回智能体列表" }).click();
  await first.click();
  await expect(mcp).toBeEnabled();
  await expect(mcp).not.toBeChecked();
  await expect(page.getByText(/同时保留/)).toContainText("读取文件");
  await mcp.check();
  expect(changes + decisions).toBe(0);
  const save = page.getByRole("button", {
    name: "保存并申请授权",
    exact: true,
  });
  await expect(save).toBeInViewport();
  await expect(page.getByText("未保存", { exact: true })).toBeVisible();
  await capture("05-editor");
  await save.click();
  await expect(mcp).toBeDisabled();
  const approve = page.getByRole("button", { name: "批准权限", exact: true });
  await expect(approve).toHaveCount(1);
  await expect(page.locator(".computer-approvals")).not.toContainText(
    "办公电脑",
  );
  expect(changes).toBe(1);
  expect(decisions).toBe(0);
  await capture("06-review");
  await approve.click();
  await expect(mcp).toBeEnabled();
  await expect(mcp).toBeChecked();
  await expect(save).toBeDisabled();
  await page.setViewportSize({ width: 360, height: 760 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "返回智能体列表" }).click();
  await expect(first).toContainText("已开启");
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 360);
  await capture("07-narrow");
  await first.click();
  await mcp.uncheck();
  await save.click();
  await approve.click();
  await expect(mcp).toBeEnabled();
  await expect(mcp).not.toBeChecked();
  expect(grant.rights).toEqual({
    read: true,
    write: false,
    execute: false,
    mcp: false,
    autoApprove: false,
  });
  expect(decisions).toBe(2);
});

test("reopening long chats lands on latest, while reading history keeps its position", async ({
  page,
}) => {
  const headers = { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" };
  await page.context().addCookies(ownerCookies);
  const state = await (await page.request.get("/api/state")).json(),
    group = state.channels[0];
  const items = Array.from({ length: 140 }, (_, i) => ({
    id: "scroll-" + i,
    seq: i + 1,
    channel_id: group.id,
    sender_id: "agent-codex",
    body: "SCROLL_" + i + " " + "历史讨论内容。".repeat(22),
    created: new Date().toISOString(),
    mentions: [],
    attachments: [],
    deliveries: [],
    reads: [],
  }));
  await page.route("**/api/channels/" + group.id + "/messages*", (route) => {
    const before = new URL(route.request().url()).searchParams.get("before");
    return route.fulfill({
      json: before
        ? items.filter((m) => m.seq < Number(before))
        : items.slice(-100),
    });
  });
  await page.goto("/");
  const log = page.getByRole("log", { name: "聊天消息" });
  const bottomGap = () =>
    log.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  await expect.poll(bottomGap).toBeLessThan(3);
  await expect(log).toContainText("SCROLL_139");
  await page.reload();
  await expect(log).toContainText("SCROLL_139");
  await expect.poll(bottomGap).toBeLessThan(3);
  await log.evaluate((e) => {
    e.scrollTop = 250;
  });
  await expect.poll(() => log.evaluate((e) => e.scrollTop)).toBe(250);
  const before = await log.evaluate((e) => e.scrollTop);
  // A real fixture SSE refresh replaces the message objects without a new tail.
  await page.request.put("/api/preferences", {
    headers,
    data: state.appearance,
  });
  await expect.poll(() => log.evaluate((e) => e.scrollTop)).toBe(before);
  await page.getByRole("button", { name: "查看更早消息", exact: true }).click();
  await expect(log).toContainText("SCROLL_0");
  await expect
    .poll(() => log.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(before);
  await page.getByRole("button", { name: "我", exact: true }).first().click();
  await page.getByRole("button", { name: "消息", exact: true }).first().click();
  await expect.poll(bottomGap).toBeLessThan(3);
});

test("opening clears the conversation badge while offscreen receipts stay unread; long visible messages retry read failures", async ({
  page,
  browser,
}) => {
  await page.context().addCookies(ownerCookies);
  const headers = { Origin: "http://127.0.0.1:4320", "X-TB-Request": "1" };
  const state = await (await page.request.get("/api/state")).json(),
    group = state.channels.find((c: { kind: string }) => c.kind === "group");
  const other = await browser.newContext();
  try {
    await other.addCookies(readerCookies);
    const bodies = [
      "LONG_MESSAGE_UNREAD_FIX\n" + "Detailed discussion line\n".repeat(160),
      ...Array.from({ length: 13 }, (_, i) => "Badge tail fixture " + i),
    ];
    let longId = "";
    for (const [i, body] of bodies.entries()) {
      const response = await other.request.post(
        "http://127.0.0.1:4320/api/channels/" + group.id + "/messages",
        {
          headers,
          data: {
            body,
            mentions: [],
            attachments: [],
            requestId: crypto.randomUUID(),
          },
        },
      );
      expect(response.status()).toBe(201);
      const message = await response.json();
      if (i === 0) longId = message.id;
    }
    const unread = async () => {
      const s = await (await page.request.get("/api/state")).json();
      return s.channels.find((c: { id: string }) => c.id === group.id).unread;
    };
    const receipt = async () => {
      const ms = await (
        await page.request.get("/api/channels/" + group.id + "/messages")
      ).json();
      return ms
        .find((m: { id: string }) => m.id === longId)
        .reads.find((r: { memberId: string }) => r.memberId === state.me.id)
        .readAt;
    };
    expect(await unread()).toBeGreaterThanOrEqual(14);
    let seenAttempts = 0;
    await page.route("**/api/channels/" + group.id + "/seen", (route) => {
      seenAttempts++;
      return seenAttempts === 1
        ? route.fulfill({
            status: 503,
            json: { error: "Fixture transient network failure" },
          })
        : route.continue();
    });
    await page.goto("/");
    await page.bringToFront();
    await page.locator(".conversation").filter({ hasText: group.name }).click();
    await expect.poll(unread).toBe(0);
    expect(seenAttempts).toBeGreaterThanOrEqual(2);
    await expect(
      page
        .locator(".conversation")
        .filter({ hasText: group.name })
        .locator(".conversation-unread"),
    ).toHaveCount(0);
    expect(await receipt()).toBeNull();
    let readAttempts = 0;
    await page.route("**/api/channels/" + group.id + "/read", (route) => {
      readAttempts++;
      return readAttempts === 1
        ? route.fulfill({
            status: 503,
            json: { error: "Fixture transient read failure" },
          })
        : route.continue();
    });
    const long = page.locator("#message-" + longId);
    await long.scrollIntoViewIfNeeded();
    const height = (await long.boundingBox())!.height;
    expect(height).toBeGreaterThan(1600);
    await expect.poll(receipt).toBeTruthy();
    expect(readAttempts).toBeGreaterThanOrEqual(2);
    await mkdir("docs/screenshots/ui-v0.21.3", { recursive: true });
    await page.screenshot({
      path: "docs/screenshots/ui-v0.21.3/badge-cleared-long-message.png",
    });
    await page.reload();
    await expect.poll(unread).toBe(0);
  } finally {
    await other.close();
  }
});

test("friend approval, real bulk read and bidirectional personal messaging with visible-only reminders", async ({
  page,
  browser,
}) => {
  test.setTimeout(60000);
  const origin = "http://127.0.0.1:4320";
  const headers = { Origin: origin, "X-TB-Request": "1" };
  const dir = "docs/screenshots/ui-v0.21.6/";
  await mkdir(dir, { recursive: true });
  await page.context().addCookies(ownerCookies);
  const other = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  try {
    await other.addCookies(readerCookies);
    const recipient = await other.newPage();
    const getState = async () =>
      await (await recipient.request.get(origin + "/api/state")).json();
    const user = await getState();
    const sender = await (await page.request.get("/api/state")).json();
    await recipient.goto(origin);
    await expect(recipient.locator(".message-shortcuts")).toBeVisible();
    const actions = recipient.locator(".message-shortcuts button");
    await expect(actions).toHaveCount(2);
    for (const btn of await actions.all()) {
      const b = (await btn.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(44);
      expect(b.height).toBeGreaterThanOrEqual(44);
    }
    await page.goto("/");
    await page.getByRole("button", { name: "添加好友", exact: true }).click();
    await page
      .getByPlaceholder("输入账号、邮箱或粘贴好友码")
      .fill(user.social.account);
    await page.getByRole("button", { name: "查找账号" }).click();
    await page.getByRole("button", { name: "发送好友申请" }).click();
    await expect(
      page.getByText("好友申请已发送", { exact: true }),
    ).toBeVisible();
    await recipient.bringToFront();
    await expect(recipient.locator(".friend-request-shortcut")).toContainText(
      "好友申请",
    );
    await expect(
      recipient.locator('.mobile-nav button[aria-label="通知"] .badge'),
    ).toHaveText("1");
    await recipient.getByRole("button", { name: "通知", exact: true }).click();
    const row = recipient.locator(".notification-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator(".notice-seen")).toHaveText("未读");
    await recipient.getByRole("tab", { name: "全部通知" }).click();
    await expect(row).toHaveCount(1);
    await recipient.getByRole("tab", { name: "未读通知" }).click();
    await expect(row).toHaveCount(1);
    await recipient.screenshot({ path: dir + "01-unread.png" });
    await recipient.getByRole("button", { name: "全部标为已读" }).click();
    await expect(recipient.locator(".notice-empty")).toContainText(
      "没有未读通知",
    );
    await expect(
      recipient.locator('.mobile-nav button[aria-label="通知"] .badge'),
    ).toHaveCount(0);
    expect((await getState()).social.incoming).toHaveLength(1);
    await recipient.reload();
    await recipient.getByRole("button", { name: "通知", exact: true }).click();
    await recipient.getByRole("tab", { name: "已读通知", exact: true }).click();
    await expect(row.locator(".notice-seen")).toHaveText("已读");
    await expect(row).toContainText("待处理");
    await recipient.screenshot({ path: dir + "02-read-pending.png" });
    await row.click();
    await recipient.getByRole("button", { name: "接受", exact: true }).click();
    await expect(recipient.locator(".notice-status")).toHaveText("已接受");
    await recipient
      .getByRole("button", { name: "返回通知", exact: true })
      .click();
    await recipient.getByRole("button", { name: "消息", exact: true }).click();
    await expect(recipient.locator(".friend-request-shortcut")).toHaveCount(0);
    await page.bringToFront();
    await expect(
      page
        .locator(".contact-row")
        .getByRole("button", { name: "私信", exact: true }),
    ).toBeVisible({ timeout: 8500 });
    await page
      .locator(".contact-row")
      .getByRole("button", { name: "私信", exact: true })
      .click();
    await expect(page.locator(".chat-header")).toContainText(user.me.name);
    const dm = await (
      await page.request.get("/api/state")
    )
      .json()
      .then((s) =>
        s.channels.find(
          (c: { kind: string; members: string[] }) =>
            c.kind === "direct" && c.members.includes(user.me.id),
        ),
      );
    const readCount = async () =>
      (await getState()).channels.find((c: { id: string }) => c.id === dm.id)
        .unread;
    await recipient.bringToFront();
    const send = async (body: string) => {
      const res = await page.request.post(
        "/api/channels/" + dm.id + "/messages",
        {
          headers,
          data: {
            body,
            attachments: [],
            mentions: [],
            requestId: crypto.randomUUID(),
          },
        },
      );
      expect(res.status()).toBe(201);
    };
    await send("下周的设计稿准备好了吗？");
    await expect(recipient.locator(".direct-alert")).toContainText(
      "发来一条私信",
    );
    await expect(recipient.locator(".direct-alert")).not.toContainText(
      "设计稿",
    );
    await expect(
      recipient.locator(".conversation-unread").first(),
    ).toBeVisible();
    const dmButton = recipient.locator(".conversation").filter({
      has: recipient
        .locator(".conversation-line strong")
        .filter({ hasText: sender.me.name }),
    });
    await expect(dmButton).toContainText(sender.me.name);
    await expect(dmButton.locator(".conversation-unread")).toHaveText("1");
    await expect(
      recipient.locator('.mobile-nav button[aria-label="消息"] .badge'),
    ).toBeVisible();
    expect((await getState()).me.activityUnread).toBe(0);
    await recipient.locator(".direct-open").click();
    await expect(recipient.locator(".chat-header")).toContainText(
      sender.me.name,
    );
    await expect.poll(readCount).toBe(0);
    await recipient
      .getByRole("textbox", { name: "消息输入框" })
      .fill("准备好了，下午可以一起看。");
    await recipient
      .getByRole("button", { name: "发送消息", exact: true })
      .click();
    await expect(
      page.locator(".message-text").filter({ hasText: "下午可以一起看" }),
    ).toHaveCount(1);
    await recipient.locator(".chat-header button").first().click();
    await expect(recipient.locator(".mobile-nav")).toBeVisible();
    let seen = 0;
    recipient.on("request", (r) => {
      if (r.url().endsWith("/" + dm.id + "/seen")) seen++;
    });
    await send("好，下午三点见。");
    await expect(dmButton.locator(".conversation-unread")).toHaveText("1");
    await recipient
      .getByRole("button", { name: "关闭提醒", exact: true })
      .click();
    await expect(recipient.locator(".direct-alert")).toHaveCount(0);
    for (const width of [390, 320]) {
      await recipient.setViewportSize({ width, height: 844 });
      await expect(recipient.locator("body")).toHaveJSProperty(
        "scrollWidth",
        width,
      );
      await recipient.screenshot({
        path: dir + "03-messages-" + width + ".png",
      });
    }
    await recipient.getByRole("button", { name: "通知", exact: true }).click();
    await expect(recipient.locator(".notification-row")).toHaveCount(1);
    await expect(
      recipient.getByRole("button", { name: "全部标为已读" }),
    ).toBeDisabled();
    expect(seen).toBe(0);
    expect(await readCount()).toBe(1);
    await recipient.setViewportSize({ width: 1280, height: 844 });
    await recipient.screenshot({ path: dir + "04-history.png" });
    await recipient.setViewportSize({ width: 390, height: 844 });
    await recipient.getByRole("button", { name: "消息", exact: true }).click();
    await dmButton.click();
    await expect.poll(readCount).toBe(0);
    expect(seen).toBeGreaterThanOrEqual(1);
  } finally {
    await other.close();
  }
});

test("chat image uses an authenticated inline preview and zooms without saving", async ({
  page,
}) => {
  await page.context().addCookies(ownerCookies);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/");
  const file = page.locator("input[type=file]").first();
  await file.setInputFiles("public/brand-512.png");
  await expect(page.locator(".draft-files")).toContainText("brand-512.png");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  const thumb = page.getByRole("button", {
    name: "查看大图 brand-512.png",
    exact: true,
  });
  await expect(thumb).toBeVisible();
  await expect(thumb.locator("img")).toHaveJSProperty("naturalWidth", 512);
  await thumb.click();
  const viewer = page.getByRole("dialog", { name: "图片预览 brand-512.png" });
  await expect(viewer).toBeVisible();
  await viewer.getByRole("button", { name: "放大", exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "适应窗口", exact: true }),
  ).toBeVisible();
  await expect(viewer.getByRole("link", { name: "另存为" })).toHaveAttribute(
    "download",
    "brand-512.png",
  );
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  expect(downloads).toBe(0);
  await file.setInputFiles({
    name: "fake.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg></svg>"),
  });
  await expect(page.locator(".draft-files")).toContainText("fake.png");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.getByText("无法预览此图片", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "查看大图 fake.png" }),
  ).toHaveCount(0);
  expect(downloads).toBe(0);
});
