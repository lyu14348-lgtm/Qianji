import { test, expect, type Page } from "@playwright/test";
import type { ExecutionTarget } from "../../src/types";

const target = {
  agentId: "agent-codex",
  agentName: "Codex",
  deviceName: "公司电脑",
  workspaceId: "office",
  workspaceName: "报表",
  projectName: "店铺经营",
  channelId: "shop",
  grantVersion: 2,
  online: true,
  isOwner: true,
  autoApprove: false,
  approvalVersion: 0,
  rights: { read: true, write: false, execute: false, mcp: true },
};

async function chatFixture(page: Page, kind: "direct" | "group" = "direct") {
  const created = new Date().toISOString();
  const owner = { id: "me", name: "本人", role: "owner", kind: "human" };
  const agent = { id: "agent-codex", name: "Codex", role: "", kind: "agent" };
  const members = [owner, agent];
  if (kind === "group")
    members.push({ id: "agent-qoder", name: "Qoder", role: "", kind: "agent" });
  const channel = {
    id: "fixture",
    name: kind === "group" ? "项目群" : "Codex",
    created,
    kind,
    members: members.map((m) => m.id),
    last: null,
  };
  const messages: object[] = [];
  const fixture = {
    agent,
    accent: "ocean",
    messages,
    targets: [
      target,
      { ...target, deviceName: "家庭电脑", workspaceId: "home", online: false },
    ] as ExecutionTarget[],
    sent: [] as Record<string, unknown>[],
    answers: [] as Record<string, unknown>[],
    interaction: null as null | { kind: string; expires: number },
    failOnce: false,
    project: false,
    workspaces: [] as object[],
    permissionRequests: [] as { path: string; body: unknown }[],
  };
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event("ready")));
      }
      close() {}
    } as unknown as typeof EventSource;
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(4);
    const reply = (json: unknown) => route.fulfill({ json });
    const interaction = fixture.interaction && {
      id: "interaction",
      jobId: "job",
      sourceMessageId: "source",
      channelId: channel.id,
      agentName: "Codex",
      deviceName: target.deviceName,
      workspaceName: target.workspaceName,
      prompt: "处理测试请求",
      requesterName: "发起人甲",
      ownerName: "电脑所有人乙",
      ...fixture.interaction,
    };
    if (path === "/bootstrap")
      return reply({ needsSetup: false, emailRequired: false });
    if (path === "/state")
      return reply({
        me: { ...owner, language: "zh-CN" },
        members,
        channels: fixture.project
          ? [
              channel,
              { ...channel, id: "shop", kind: "group", name: "店铺经营" },
            ]
          : [channel],
        notifications: [],
        appearance: {
          mode: "system",
          accent: fixture.accent,
          reduceMotion: false,
          reduceTransparency: false,
          version: 0,
        },
        interactions: interaction ? [interaction] : [],
      });
    if (path === "/computer/targets")
      return reply({ targets: fixture.targets });
    if (path === "/computer/workspaces")
      return reply(new URL(request.url()).search ? [] : fixture.workspaces);
    if (
      path.startsWith("/computer/") &&
      request.method() !== "GET" &&
      (path.endsWith("/decision") || path.includes("/grants/"))
    ) {
      fixture.permissionRequests.push({ path, body: request.postDataJSON() });
      return reply({ ok: true });
    }
    if (path === "/channels/fixture/messages") {
      if (request.method() === "GET") return reply(messages);
      const body = request.postDataJSON();
      fixture.sent.push(body);
      if (fixture.failOnce) {
        fixture.failOnce = false;
        return route.abort();
      }
      messages.push({
        ...body,
        channel_id: channel.id,
        sender_id: owner.id,
        id: "source" + messages.length,
        seq: messages.length + 1,
        created,
        deliveries: [{ memberId: agent.id, status: "running" }],
        reads: [],
        computerTarget: fixture.targets.find(
          (t) => t.workspaceId === body.computerTarget?.workspaceId,
        ),
      });
      return reply({ ok: true });
    }
    if (path === "/computer/interactions/interaction")
      return reply({
        ...interaction,
        target:
          interaction?.kind === "file"
            ? "群内所有成员 · 项目群 · 报表.csv · 6 B"
            : "测试站点 · example.invalid",
      });
    if (path === "/computer/interactions/interaction/answer") {
      fixture.answers.push(request.postDataJSON());
      fixture.interaction = null;
      messages.push({
        channel_id: channel.id,
        sender_id: agent.id,
        id: "output" + messages.length,
        seq: 10,
        created,
        mentions: [],
        deliveries: [],
        reads: [],
        body: "处理结果",
        attachments: [
          { id: "file", name: "订单表.csv", size: 6, sha256: "a".repeat(64) },
        ],
      });
      return reply({ ok: true });
    }
    if (path === "/files/file")
      return route.fulfill({ body: "sample", contentType: "text/csv" });
    return reply({ ok: true });
  });
  return fixture;
}

const chooser = (page: Page) =>
  page.getByRole("button", { name: /^执行电脑和文件夹/ });
const panel = (page: Page) => page.getByRole("dialog", { name: "执行方式" });

test("desktop offers newer interface, protects a draft and refreshes only on request", async ({page}) => {
  await chatFixture(page);
  await page.addInitScript(() => {
    (window as any).threeBodyDesktop = {
      state: async () => ({}),
      device: async () => ({ id: "test-pc", clientVersion: "0.22.2", name: "测试电脑", platform: "win32" }),
      connection: async () => ({ url: null }),
      inspectProviders: async () => ({ snapshots: [] }),
    };
  });
  await page.route("**/api/health", route => route.fulfill({ json: {ok:true, version:"9.9.9", mode:"server"} }));
  await page.goto("/");
  const update = page.getByRole("button", {name: "立即更新", exact: true});
  await expect(update).toBeVisible();
  const input = page.getByLabel("消息输入框");
  await input.fill("草稿");
  await expect(update).toBeHidden();
  await input.fill("");
  await page.getByRole("button", {name:"稍后", exact:true}).click();
  await expect(update).toBeHidden();
  await page.reload();
  await expect(update).toBeVisible();
  await Promise.all([page.waitForEvent("framenavigated", frame => frame === page.mainFrame()), update.click()]);
});

for (const group of [false, true]) {
  test(
    "local session picker separates desktop approvals and account controls " +
      (group ? "group" : "direct"),
    async ({ page }) => {
      const f = await chatFixture(page, group ? "group" : "direct");
      const base = {
        ...target,
        channelId: group ? "fixture" : "shop",
        isOwner: true,
        approvalVersion: 1,
      };
      f.targets = [base];
      const events: unknown[] = [];
      await page.exposeFunction("recordLocal", (args: unknown) =>
        events.push(args),
      );
      await page.addInitScript((guest) => {
        const record = (window as any).recordLocal;
        let active = true;
        let delegated = true;
        (window as any).threeBodyDesktop = {
          state: async () => ({}),
          device: async () => ({
            id: "fixture-pc",
            platform: "win32",
            name: "测试电脑",
          }),
          inspectProviders: async () => ({
            snapshots: [],
            installationId: "fixture-pc",
          }),
          connection: async () => ({ url: null }),
          workThread: async (action: string, input: any) => {
            await record({ action, ...input });
            return action === "list"
              ? [
                  {
                    id: "local-only",
                    title: "公开演示",
                    updatedAt: Date.now(),
                  },
                  {
                    id: "other-local",
                    title: "另一项工作",
                    updatedAt: Date.now(),
                  },
                ]
              : { nativeThread: "opaque" };
          },
          accountVault: async (action: string, input: any) => {
            if (action === "revoke" && input.id === "one") delegated = false;
            return {
              canOpen: true,
              items: [
                {
                  alias: "测试邮箱",
                  site: "https://demo.invalid",
                  id: "one",
                  hasLogin: true,
                  delegated,
                },
              ],
            };
          },
          deskShare: async (action: string) => {
            if (action !== "status") await record({ action });
            if (action === "stop") active = false;
            return {
              phase: active ? "sharing" : "off",
              expires: Date.now() + 7200000,
              guest,
              viewerName: guest ? "小林" : "",
              online: true,
              canTap: active,
            };
          },
        };
      }, group);
      let linked = false;
      await page.route("**/api/work-sessions*", (route) => {
        if (route.request().method() === "POST") {
          const b = route.request().postDataJSON();
          expect(b.nativeThread).toBe("opaque");
          expect(JSON.stringify(b)).not.toContain("local-only");
          expect(!!b.confirmGroup).toBe(group);
          linked = true;
        }
        return route.fulfill({
          json: {
            group,
            revision: 1,
            installationId: "fixture-pc",
            provider: "codex",
            currentId: "t",
            canEditPersonal: !group,
            personalNotes: "",
            sharedNotes: "",
            sessions: [
              {
                id: "t",
                title: "开发",
                updated: Date.now(),
                turns: 0,
                notes: "",
                summary: "",
                linked,
                nativeKey: "token",
              },
            ],
          },
        });
      });
      await page.setViewportSize({ width: 1010, height: 728 });
      await page.goto("/");
      await expect(chooser(page)).toBeVisible();
      await page.getByRole("button", { name: "工作会话", exact: true }).click();
      const d = page.getByRole("dialog", { name: "工作会话" });
      await d.getByLabel("执行范围").selectOption("office");
      await expect(
        d.getByRole("button", { name: "选择已有对话" }),
      ).toBeVisible();
      const vault = d.getByRole("button", { name: "密码", exact: true });
      await expect(vault).toHaveCount(1);
      await expect(d.locator(".wk-tabs button")).toHaveText(["会话","记忆","电脑","密码"]);
      await d.getByRole("button",{name:"记忆",exact:true}).click();
      await expect(d.getByText("历史摘要",{exact:true})).toBeVisible();
      await d.getByRole("button",{name:"会话",exact:true}).click();
      if (group) await expect(d.getByText(/群专用对话/)).toBeVisible();
      else {
        await vault.click();
        await expect(d.getByText("已授权智能体填入")).toBeVisible();
        await capture(page, "account-vault");
        await d
          .getByRole("button", { name: "撤销智能体填入权限 测试邮箱" })
          .click();
        await expect(d.getByText("仅本人填入")).toBeVisible();
        await expect(
          d.getByRole("button", { name: /撤销智能体填入权限/ }),
        ).toHaveCount(0);
        await d.getByRole("button", { name: "会话", exact: true }).click();
      }
      await d.getByRole("button", { name: "选择已有对话" }).click();
      await d
        .getByRole("searchbox", { name: "搜索对话标题或编号" })
        .fill("公开演示");
      await expect(
        d.getByLabel("本机对话").locator('option[value="other-local"]'),
      ).toHaveCount(0);
      await d.getByLabel("本机对话").selectOption("local-only");
      await d.getByRole("button", { name: "在本机确认关联" }).click();
      await expect(d.getByRole("button", { name: "解除关联" })).toBeVisible();
      await expect(d.getByText(/已关联，发消息后继续/)).toBeVisible();
      await expect(d).not.toContainText(/\bCLI\b|已压缩 \d/);
      await capture(page, group ? "group-linked" : "direct-linked");
      await d.getByRole("button", { name: "电脑", exact: true }).click();
      await expect(d.getByText("正在共享主屏幕")).toBeVisible();
      await expect(
        d.getByText(group ? /群成员 · 小林/ : "我的手机"),
      ).toBeVisible();
      await expect(d.getByRole("timer")).toHaveCount(group ? 1 : 0);
      if (group)
        await expect(d.getByRole("timer")).toContainText(/剩余 [12]:\d\d:\d\d/);
      await expect(d).not.toContainText(/配对手机|最长 5 分钟|配对码|每次询问/);
      await expect(d.getByText("本人直连 · 群成员限时访问")).toBeVisible();
      await expect(d.getByRole("combobox", { name: "执行范围" })).toHaveCount(
        0,
      );
      if (group) await expect(d.getByText(/撤销这位成员的授权/)).toBeVisible();
      await d.getByRole("button", { name: "会话", exact: true }).click();
      await d.getByRole("button", { name: "电脑", exact: true }).click();
      await expect(d.getByText("正在共享主屏幕")).toBeVisible();
      expect(events).toContainEqual(
        expect.objectContaining({
          action: "bind",
          group,
          provider: "codex",
          workspaceId: "office",
        }),
      );
      expect(events).not.toContainEqual({ action: "start" });
      expect(events).not.toContainEqual({ action: "stop" });
      await capture(page, group ? "group-local" : "direct-local");
      await d.getByRole("button", { name: "停止共享" }).click();
      await expect(d.getByText("本机在线")).toBeVisible();
      await expect(d.getByText(/一次性 4 位授权码/)).toBeVisible();
      await expect(d.getByText(/手机登录同一账号/)).toBeVisible();
      expect(events).toContainEqual({ action: "stop" });
      await capture(page, group ? "group-online" : "direct-online");
    },
  );
}

async function capture(page: Page, name: string) {
  await page.screenshot({
    path: test.info().outputPath(name + ".png"),
    animations: "disabled",
  });
}

function receiptMessage(seq: number, statuses: string[]) {
  return {
    id: "group-" + seq,
    channel_id: "fixture",
    sender_id: "me",
    seq,
    created: new Date().toISOString(),
    body: seq === 1 ? "请大家整理这次活动的资料。" : "请按上次的分工继续。",
    mentions: [],
    attachments: [],
    reads: [
      { memberId: "agent-codex", readAt: Date.now() },
      { memberId: "agent-qoder", readAt: null },
    ],
    deliveries: statuses.map((status, i) => ({
      memberId: ["agent-codex", "agent-qoder"][i] || "member-" + i,
      status,
    })),
  };
}

test("group reply details stay separate from reader names and preserve the draft", async ({
  page,
}) => {
  const fixture = await chatFixture(page, "group");
  fixture.messages.push(
    receiptMessage(1, ["cli_missing", "waiting_login", "platform_received"]),
  );
  await page.setViewportSize({ width: 1280, height: 780 });
  await page.goto("/");
  await page.locator(".conversation").first().click();
  const input = page.getByLabel("消息输入框");
  await input.fill("我会补上活动预算。");
  const summary = page.getByRole("button", { name: "2 个智能体需关注" });
  const details = page.getByRole("list", { name: "智能体回复详情" });
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(/这台电脑还未安装该智能体/)).toHaveCount(0);
  await capture(page, "group-receipts");
  await summary.click();
  await expect(details.locator("li")).toHaveCount(2);
  await expect(details.locator("li").first()).toContainText("Codex");
  await expect(details.locator("li").first()).toContainText(
    "这台电脑还未安装该智能体",
  );
  await expect(details.locator("li").last()).toContainText(
    "请在电脑上登录对应的智能体",
  );
  await capture(page, "group-receipts-open");
  await page.locator(".read-receipt-button").click();
  await expect(details).toHaveCount(0);
  await expect(page.locator(".read-receipt-detail")).toContainText("Qoder");
  await summary.press("Enter");
  await expect(details).toBeVisible();
  await expect(page.locator(".read-receipt-detail")).toHaveCount(0);
  await summary.press("Space");
  await expect(details).toHaveCount(0);
  await expect(input).toHaveValue("我会补上活动预算。");
  expect(fixture.sent).toEqual([]);
});

test("compact group chat keeps approvals and uncertain actions visible outside reply details", async ({
  page,
}) => {
  const fixture = await chatFixture(page, "group");
  fixture.messages.push(
    receiptMessage(1, [
      "replied",
      "queued",
      "awaiting_approval",
      "operation_uncertain",
      "unrecognized_status",
    ]),
  );
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await page.locator(".conversation").first().click();
  const summary = page.getByRole("button", {
    name: "已回复 1 · 排队中 1 · 需关注 1",
  });
  const approvals = page.getByRole("button", { name: "查看审批", exact: true });
  await expect(summary).toBeVisible();
  await expect(approvals).toBeVisible();
  await expect(page.getByText(/操作结果待确认，请勿重复执行/)).toBeVisible();
  await summary.click();
  const detail = page.locator(".reply-detail");
  await expect(detail.locator("li")).toHaveCount(3);
  await expect(detail).toContainText("状态待核对");
  await expect(approvals).toBeVisible();
  expect(
    await detail.evaluate((e) => e.scrollWidth <= e.clientWidth),
  ).toBeTruthy();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
  await approvals.click();
  await expect(page.locator(".message-log")).not.toBeVisible();
  expect(fixture.sent).toHaveLength(0);
});

test("private auto-approval shows the selected scope and stays off on dismissal", async ({
  page,
}) => {
  const f = await chatFixture(page);
  f.agent.name = "Antigravity";
  f.accent = "jade";
  f.targets = [
    {
      ...target,
      agentName: f.agent.name,
      channelId: "fixture",
      deviceName: "专项拍剪",
      projectName: "我的项目群",
      workspaceName: "二维码",
    },
  ];
  await page.emulateMedia({ colorScheme: "dark" });
  await page.route("**/api/work-sessions*", (route) =>
    route.fulfill({
      json: {
        group: false,
        revision: 1,
        provider: "antigravity",
        currentId: "first",
        canEditPersonal: true,
        personalNotes: "",
        sharedNotes: "",
        sessions: [
          {
            id: "first",
            title: "默认会话",
            notes: "",
            summary: "",
            turns: 0,
            updated: Date.now(),
          },
        ],
      },
    }),
  );
  const changes: unknown[] = [];
  await page.route("**/api/computer/targets/auto-approve", (route) => {
    changes.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.locator(".execution-approval").click();
  const toggle = page.getByRole("switch", { name: "自动审批" });
  const prompt = page.getByRole("dialog", { name: "开启自动审批？" });
  await toggle.click();
  await expect(prompt).toContainText("Antigravity · 本次私信");
  await expect(prompt.locator("dd")).toHaveText([
    "专项拍剪",
    "我的项目群",
    "二维码",
  ]);
  await expect(prompt).toContainText("登录验证和发送文件仍需你确认");
  await expect(
    prompt.getByRole("button", { name: "开启自动审批" }),
  ).not.toBeFocused();
  await prompt.screenshot({
    path: test.info().outputPath("approval-dark.png"),
  });
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await page.emulateMedia({ colorScheme: "light" });
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await prompt.screenshot({
    path: test.info().outputPath("approval-light.png"),
  });
  await page.setViewportSize({ width: 320, height: 360 });
  expect(
    await prompt.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await prompt
    .getByRole("button", { name: "开启自动审批" })
    .scrollIntoViewIfNeeded();
  await expect(
    prompt.getByRole("button", { name: "开启自动审批" }),
  ).toBeInViewport();
  await prompt.getByRole("button", { name: "关闭确认框" }).click();
  await expect(toggle).not.toBeChecked();
  expect(changes).toEqual([]);
});

for (const kind of ["direct", "group"] as const) {
  test(
    "chat approval opens for the selected computer without changing the draft or routing " +
      kind,
    async ({ page }) => {
      const fixture = await chatFixture(page, kind);
      const rule = {
        ...target,
        isOwner: true,
        autoApprove: kind === "direct",
        approvalVersion: 4,
        rights: { ...target.rights, autoApprove: kind === "group" },
      };
      fixture.targets = [rule];
      await page.route("**/api/work-sessions*", (route) => {
        const url = new URL(route.request().url());
        expect(url.searchParams.get("workspaceId")).toBe("office");
        expect(url.searchParams.get("agentId")).toBe(target.agentId);
        expect(url.searchParams.get("channelId")).toBe("fixture");
        return route.fulfill({
          json: {
            group: kind === "group",
            revision: 1,
            provider: "codex",
            currentId: "first",
            sessions: [
              {
                id: "first",
                title: "整理销售报表",
                notes: "",
                summary: "",
                turns: 4,
                updated: Date.now(),
              },
            ],
            canEditPersonal: true,
            personalNotes: "",
            sharedNotes: "",
          },
        });
      });
      await page.goto("/");
      if (kind === "group") {
        await chooser(page).click();
        await panel(page)
          .getByRole("button", { name: /公司电脑/ })
          .click();
      }
      await expect(
        page.locator(".conversation-welcome .avatar.agent img").first(),
      ).toHaveAttribute("src", "/assets/codex.png");
      const input = page.getByLabel("消息输入框");
      await input.fill("帮我汇总今天的订单");
      const mode = chooser(page);
      const approval = page.locator(".execution-approval");
      await expect(approval).toContainText(
        rule.autoApprove ? "本人任务自动审批" : "每次询问",
      );
      await expect(approval).toContainText(
        kind === "group" ? "本群" : "本次私信",
      );
      const before = await mode.getAttribute("aria-label");
      await capture(page, kind + "-composer-approval");
      await approval.click();
      const d = page.getByRole("dialog", { name: "工作会话" });
      await expect(d.getByRole("switch", { name: "自动审批" })).toBeChecked({
        checked: rule.autoApprove,
      });
      await capture(page, kind + "-approval-settings");
      await d.getByRole("button", { name: "回到对话" }).click();
      await expect(d).toHaveCount(0);
      await expect(input).toHaveValue("帮我汇总今天的订单");
      await expect(mode).toHaveAttribute("aria-label", before!);
      expect(fixture.sent).toHaveLength(0);
    },
  );
}

test("compact chat keeps the computer selector and the verified approval accessible", async ({
  page,
}) => {
  const f = await chatFixture(page);
  f.targets = [
    {
      ...target,
      deviceName: "活动组的办公电脑".repeat(4),
      workspaceName: "项目报表".repeat(5),
      autoApprove: true,
      approvalVersion: 2,
    },
  ];
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.locator(".conversation").first().click();
  const approval = page.locator(".execution-approval");
  await expect(approval).toContainText("本人任务自动审批");
  await expect(chooser(page)).toHaveAccessibleName(/活动组的办公电脑/);
  for (const node of [
    approval,
    chooser(page),
    page.getByLabel("发送消息", { exact: true }),
  ]) {
    const rect = await node.boundingBox();
    expect(rect!.height).toBeGreaterThanOrEqual(40);
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(320);
  }
  expect(
    await approval.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
  await capture(page, "compact-approval");
});

test("an unverified chat never advertises the folder default as active", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  const unverified = {
    ...target,
    autoApprove: undefined,
    rights: { ...target.rights, autoApprove: true },
  };
  fixture.targets = [unverified];
  await page.goto("/");
  await expect(page.locator(".execution-approval")).toContainText("待核对");
  await expect(chooser(page)).not.toHaveAccessibleName(/自动审批/);
  await chooser(page).click();
  await expect(panel(page)).not.toContainText("本人任务自动审批");
});

test("ambiguous private delivery opens the target picker without submitting or losing the draft", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  await page.goto("/");
  const input = page.getByLabel("消息输入框");
  const picker = chooser(page);
  await expect(picker).toContainText("选择电脑");
  await input.fill("把今天的订单汇总一下");
  await capture(page, "desktop-composer");
  const before = await input.boundingBox();
  await input.press("Enter");
  const menu = panel(page);
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("status")).toContainText("有 2 个选项");
  await expect(menu.getByRole("status")).toContainText("草稿已保留");
  await expect(menu.getByRole("button", { name: /^自动匹配/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const bounds = await menu.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThan(before!.y);
  await capture(page, "desktop-menu");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(input).toHaveValue("把今天的订单汇总一下");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await menu.getByRole("button", { name: /公司电脑/ }).click();
  await expect(input).toHaveValue("把今天的订单汇总一下");
  await expect(input).toBeFocused();
  expect(await input.boundingBox()).toEqual(before);
  expect(fixture.sent).toHaveLength(0);
  await capture(page, "desktop-selected");
  await input.press("Enter");
  await expect.poll(() => fixture.sent.length).toBe(1);
  expect(fixture.sent[0].computerTarget).toEqual({
    agentId: "agent-codex",
    workspaceId: "office",
    grantVersion: 2,
  });
});

test("automatic mode asks for an explicit private default, persists it across chat mode and never falls over to another grant", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  await page.goto("/");
  const picker = chooser(page),
    menu = panel(page);
  const auto = menu.getByRole("button", { name: /^自动匹配/ });
  await expect(picker).toContainText("选择电脑");
  await picker.click();
  await auto.click();
  await expect(menu.getByRole("status")).toContainText(
    "请选择默认电脑和文件夹",
  );
  await capture(page, "choose-default");
  await menu.getByRole("button", { name: /^家庭电脑/ }).click();
  await expect(picker).toContainText("自动匹配");
  await expect(picker).toContainText("家庭电脑");
  await picker.click();
  await menu.getByRole("button", { name: /仅讨论/ }).click();
  await page.reload();
  await expect(picker).toContainText("仅讨论");
  await picker.click();
  await expect(auto).toContainText("家庭电脑");
  await auto.click();
  await page.reload();
  await expect(picker).toContainText("家庭电脑");
  await expect(picker).toContainText("离线");
  const input = page.getByLabel("消息输入框");
  await input.fill("试用默认目标");
  await input.press("Enter");
  await expect.poll(() => fixture.sent.length).toBe(1);
  expect(fixture.sent[0].computerTarget).toEqual({
    agentId: "agent-codex",
    workspaceId: "home",
    grantVersion: 2,
  });
  await expect(input).toHaveValue("");
  fixture.targets = [target];
  await picker.click();
  await menu.getByRole("button", { name: "刷新" }).click();
  await expect(menu.getByRole("button", { name: "已刷新" })).toBeVisible();
  await expect(menu.getByRole("status")).toContainText("授权已变化");
  await auto.click();
  await expect(menu.getByRole("status")).toContainText(
    "请选择默认电脑和文件夹",
  );
  await page.keyboard.press("Escape");
  await input.fill("不能转发到公司");
  await input.press("Enter");
  await expect(menu).toBeVisible();
  expect(fixture.sent).toHaveLength(1);
});

test("private access opens the original project folder and presets require explicit submission without approval", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  fixture.project = true;
  const chatTarget = {
    ...target,
    isOwner: true,
    approvalVersion: 1,
    autoApprove: true,
  };
  fixture.targets = [chatTarget];
  const workspace = {
    id: "office",
    name: "报表",
    path: "D:\\Demo",
    device_name: "公司电脑",
    active: 1,
    online: true,
    canManage: true,
    channel_id: "shop",
    grants: [
      {
        id: "testGrant",
        agent_id: "agent-codex",
        version: 2,
        state: "approved",
        rights: target.rights,
      },
    ],
    agents: [
      { id: "agent-codex", name: "Codex" },
      { id: "agent-other", name: "Other" },
    ],
    events: [],
  };
  fixture.workspaces = [
    workspace,
    { ...workspace, id: "hidden", name: "别人的电脑", canManage: false },
    { ...workspace, id: "hidden2", name: "其他私信", channel_id: "other" },
  ];
  await page.goto("/");
  await chooser(page).click();
  await panel(page)
    .getByRole("button", { name: /管理授权/ })
    .click();
  const access = page.locator(".computer-access");
  await expect(access).not.toContainText("别人的电脑");
  await expect(access).not.toContainText("其他私信");
  await access.getByRole("button", { name: /店铺经营 \/ 报表/ }).click();
  await expect(access).not.toContainText("Other");
  await access.getByRole("button", { name: /Codex/ }).click();
  await expect(access.locator(".grant-chat-rule")).toContainText("本次私信");
  await expect(access.locator(".grant-chat-rule")).toContainText("自动审批");
  await expect(access.locator(".grant-folder-mode input")).not.toBeChecked();
  await capture(page, "private-rule");
  await access.getByRole("button", { name: "读写文件" }).click();
  await expect(access.getByRole("switch", { name: /读取文件/ })).toBeChecked();
  await expect(access.getByRole("switch", { name: /编辑文件/ })).toBeChecked();
  await expect(
    access.getByRole("switch", { name: /运行命令/ }),
  ).not.toBeChecked();
  await expect(
    access.getByRole("switch", { name: /操作浏览器与软件/ }),
  ).not.toBeChecked();
  await capture(page, "private-presets");
  expect(fixture.permissionRequests).toHaveLength(0);
  await access.getByRole("button", { name: "保存并申请授权" }).click();
  await expect(access.getByRole("status")).toContainText("权限申请已提交");
  expect(fixture.permissionRequests).toEqual([
    {
      path: "/computer/workspaces/office/grants/agent-codex",
      body: {
        version: 2,
        rights: {
          read: true,
          write: true,
          execute: false,
          mcp: false,
          autoApprove: false,
        },
      },
    },
  ]);
});

test("owner auto-approval requires separate confirmation per grant, can be revoked and reports unsupported servers", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  const grant = {
    id: "g",
    agent_id: target.agentId,
    version: 2,
    state: "approved",
    rights: { ...target.rights, mcp: false, autoApprove: false },
  };
  const workspace = {
    id: target.workspaceId,
    name: target.workspaceName,
    path: "D:\\Demo",
    device_name: target.deviceName,
    active: 1,
    online: true,
    canManage: true,
    channel_id: "fixture",
    grants: [grant],
    agents: [{ id: target.agentId, name: "Codex" }],
    events: [],
  };
  fixture.workspaces = [workspace];
  let supported = true;
  const requests: unknown[] = [];
  await page.route("**/api/computer/pending", (route) =>
    route.fulfill({
      json: {
        operations: [],
        grants:
          grant.state === "pending"
            ? [
                {
                  ...grant,
                  workspace_id: workspace.id,
                  workspace_name: workspace.name,
                  device_name: workspace.device_name,
                  agent_name: "Codex",
                  path: workspace.path,
                },
              ]
            : [],
      },
    }),
  );
  await page.route(
    "**/api/computer/workspaces/office/grants/agent-codex",
    (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      grant.state = "pending";
      grant.version++;
      grant.rights = {
        ...body.rights,
        autoApprove: supported && body.rights.autoApprove,
      };
      return route.fulfill({
        json: {
          ok: true,
          id: grant.id,
          ...(grant.rights.autoApprove ? { autoApprove: true } : {}),
        },
      });
    },
  );
  await page.route("**/api/computer/grants/g/decision", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    grant.state = body.decision === "approve" ? "approved" : "revoked";
    grant.version++;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await chooser(page).click();
  await panel(page)
    .getByRole("button", { name: /管理授权/ })
    .click();
  const access = page.locator(".computer-access");
  await access.getByRole("button", { name: /本次私信 \/ 报表/ }).click();
  await access.getByRole("button", { name: /Codex/ }).click();
  const auto = access.getByRole("switch", { name: "自动审批", exact: true });
  const mcp = access.getByRole("switch", { name: /操作浏览器与软件/ });
  const cmd = access.getByRole("switch", { name: /运行命令/ });
  const save = access.getByRole("button", { name: "保存并申请授权" });
  await expect(auto).toBeDisabled();
  await expect(auto).not.toBeChecked();
  await expect(access.locator(".access-footer")).toHaveCSS(
    "position",
    "static",
  );
  await cmd.check();
  await auto.check();
  await cmd.uncheck();
  await expect(auto).not.toBeChecked();
  await expect(auto).toBeDisabled();
  await mcp.check();
  await auto.check();
  await access.getByRole("button", { name: "仅浏览器与软件" }).click();
  await expect(auto).not.toBeChecked();
  await auto.check();
  await expect(access.locator(".auto-approval-risk")).toContainText(
    "发送文件和登录验证仍须本人确认",
  );
  expect(requests).toHaveLength(0);
  await save.click();
  const review = access.locator(".computer-approvals");
  await expect(review).toContainText("高风险");
  await expect(review).toContainText("其他人发起或智能体转交的任务仍逐次审批");
  await expect(review).toContainText("公司电脑");
  await expect(review).toContainText("Codex · 报表");
  const confirm = review.getByRole("checkbox", { name: /确认开启自动审批/ });
  const approve = review.getByRole("button", {
    name: "批准权限并开启自动审批",
  });
  await expect(approve).toBeDisabled();
  await expect(auto).toBeDisabled();
  await expect(confirm).not.toBeChecked();
  expect(requests).toEqual([
    {
      version: 2,
      rights: {
        read: false,
        write: false,
        execute: false,
        mcp: true,
        autoApprove: true,
      },
    },
  ]);
  await confirm.scrollIntoViewIfNeeded();
  await capture(page, "auto-approval-review");
  await confirm.check();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(access.locator(".access-heading")).toContainText(
    "自动审批已开启",
  );
  expect(requests[1]).toEqual({
    version: 3,
    decision: "approve",
    confirmAutoApprove: true,
  });
  await auto.uncheck();
  await expect(access).toContainText("当前自动审批仍有效");
  await save.click();
  const normal = review.getByRole("button", { name: "批准权限", exact: true });
  await expect(normal).toBeEnabled();
  await expect(confirm).toHaveCount(0);
  await normal.click();
  await expect(auto).toBeEnabled();
  expect(requests[2]).toEqual({
    version: 4,
    rights: {
      read: false,
      write: false,
      execute: false,
      mcp: true,
      autoApprove: false,
    },
  });
  expect(requests[3]).toEqual({ version: 5, decision: "approve" });
  await auto.check();
  await save.click();
  await expect(approve).toBeDisabled();
  await expect(confirm).not.toBeChecked();
  await review.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(mcp).toBeEnabled();
  expect(requests[5]).toEqual({ version: 7, decision: "revoke" });
  supported = false;
  await mcp.check();
  await auto.check();
  await save.click();
  await expect(access.getByRole("alert")).toContainText("服务器未确认自动审批");
  await expect(access).not.toContainText("自动审批申请已提交");
  await expect(confirm).toHaveCount(0);
  expect(requests).toHaveLength(7);
});

test("private chat can choose discussion on narrow screens and return to automatic routing", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  await page.locator(".conversation").first().click();
  const input = page.getByLabel("消息输入框");
  const send = page.getByRole("button", { name: "发送消息", exact: true });
  const picker = chooser(page);
  await expect(picker).toContainText("选择电脑");
  await input.fill("先聊想法");
  await send.click();
  const menu = panel(page);
  await expect(menu).toBeVisible();
  const rect = await menu.boundingBox();
  expect(rect!.width).toBe(360);
  expect(rect!.y + rect!.height).toBe(740);
  await capture(page, "mobile-sheet");
  await menu.getByRole("button", { name: /仅讨论/ }).click();
  await expect(input).toHaveValue("先聊想法");
  await expect(picker).toContainText("仅讨论");
  await capture(page, "mobile-composer");
  expect(fixture.sent).toHaveLength(0);
  await send.click();
  await expect.poll(() => fixture.sent.length).toBe(1);
  expect(fixture.sent[0].discussionOnly).toBe(true);
  expect(fixture.sent[0].computerTarget).toBeUndefined();
  await expect(page.locator(".message-log .message-text")).toHaveText(
    "先聊想法",
  );
  await expect(picker).toContainText("仅讨论");
  await picker.click();
  await expect(menu.getByRole("button", { name: /仅讨论/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fixture.targets = [target];
  await menu.getByRole("button", { name: "刷新" }).click();
  await expect(menu.getByRole("button", { name: /家庭电脑/ })).toHaveCount(0);
  await menu.getByRole("button", { name: /自动匹配/ }).click();
  await expect(picker).toContainText("自动匹配");
  await input.fill("继续汇总");
  await send.click();
  await expect.poll(() => fixture.sent.length).toBe(2);
  expect(fixture.sent[1].discussionOnly).toBeUndefined();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 360);
});

test("same-name targets remain distinguishable and long labels fit a compact dark screen", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  const shared = {
    ...target,
    deviceName: "项目电脑",
    projectName: "用户研究与产品设计",
    workspaceName: "项目文档",
  };
  fixture.targets = [
    { ...shared, workspaceId: "work-091218" },
    { ...shared, workspaceId: "work-091219" },
    {
      ...shared,
      deviceName: "这个名字很长的测试电脑".repeat(4),
      workspaceName: "长文件夹名".repeat(8),
    },
  ];
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.locator(".conversation").first().click();
  const picker = chooser(page);
  await picker.click();
  const menu = panel(page);
  await expect(menu.getByRole("button", { name: /#091218/ })).toBeVisible();
  await menu.getByRole("button", { name: /#091219/ }).click();
  await expect(picker).toHaveAccessibleName(/#091219/);
  await picker.click();
  await expect(
    menu.getByRole("button", { name: /^项目电脑.*#091219/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await capture(page, "compact-dark");
  const list = menu.locator(".execution-options");
  expect(
    await list.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await menu.getByRole("button", { name: /这个名字很长的测试电脑/ }).click();
  await expect(picker).toHaveAccessibleName(/长文件夹名/);
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
  const send = page.getByRole("button", { name: "发送消息", exact: true });
  const bounds = await picker.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThan((await send.boundingBox())!.x);
  await page.getByLabel("消息输入框").fill("整理文档");
  await send.click();
  await expect.poll(() => fixture.sent.length).toBe(1);
  expect(fixture.sent[0].computerTarget).toEqual({
    agentId: target.agentId,
    workspaceId: target.workspaceId,
    grantVersion: target.grantVersion,
  });
});

test("private computer scope stays pinned through retries and stale grants block silent reassignment", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  await page.goto("/");
  const picker = chooser(page);
  const menu = panel(page);
  const input = page.getByLabel("消息输入框");
  const send = page.getByRole("button", { name: "发送消息", exact: true });
  await expect(picker).toBeEnabled();
  await picker.click();
  await menu.getByRole("button", { name: /家庭电脑/ }).click();
  await expect(picker).toContainText("离线");
  await expect(page.locator(".execution-approval")).toContainText("电脑离线");
  await picker.click();
  await expect(menu.getByRole("button", { name: /^家庭电脑/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const office = menu.getByRole("button", { name: /^公司电脑/ });
  await expect(office).toContainText("店铺经营 / 报表");
  await expect(office).toContainText("浏览器与软件");
  await office.click();
  await input.fill("生成表格");
  fixture.failOnce = true;
  await send.click();
  await expect(picker).toBeDisabled();
  await page.getByText("重试同一条消息").click();
  await expect(page.locator(".execution-receipt")).toHaveText(
    "公司电脑 · Codex · 店铺经营 · 报表",
  );
  expect(fixture.sent[0].computerTarget).toEqual({
    agentId: "agent-codex",
    workspaceId: "office",
    grantVersion: 2,
  });
  expect(fixture.sent[1]).toEqual(fixture.sent[0]);
  fixture.targets = [{ ...target, grantVersion: 3 }];
  await page.reload();
  await expect(picker).toContainText("授权已变化");
  await input.fill("只聊想法");
  await send.click();
  await expect(menu.getByRole("status")).toContainText("电脑或授权已变化");
  expect(fixture.sent).toHaveLength(2);
  await menu.getByRole("button", { name: /仅讨论/ }).click();
  await send.click();
  await expect.poll(() => fixture.sent.length).toBe(3);
  expect(fixture.sent[2].discussionOnly).toBe(true);
  expect(fixture.sent[2].computerTarget).toBeUndefined();
  await picker.click();
  await menu.getByRole("button", { name: "管理授权" }).click();
  await expect(page.getByText(/本次私信添加专用文件夹/)).toBeVisible();
});

test("group chat names the agent and computer and allows discussion without operating", async ({
  page,
}) => {
  const fixture = await chatFixture(page, "group");
  await page.goto("/");
  const picker = chooser(page);
  await expect(picker).toContainText("群聊讨论");
  await picker.click();
  await panel(page)
    .getByRole("button", { name: /公司电脑 · Codex/ })
    .click();
  await page.getByLabel("消息输入框").fill("处理数据");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(page.locator(".execution-receipt")).toContainText("公司电脑");
  expect(fixture.sent[0].computerTarget).toEqual({
    agentId: "agent-codex",
    workspaceId: "office",
    grantVersion: 2,
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.locator(".conversation").first().click();
  await expect(picker).toContainText("公司电脑");
  await picker.click();
  await expect(
    panel(page).getByRole("button", { name: /公司电脑 · Codex/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 360);
});

test("personal verification stays out of chat and results download from the original conversation", async ({
  page,
}) => {
  const fixture = await chatFixture(page);
  fixture.interaction = { kind: "code", expires: Date.now() + 90000 };
  await page.goto("/");
  await page.locator(".chat-pane .task-requests button").click();
  await expect(page.locator(".task-request")).toContainText("example.invalid");
  await page.locator(".task-request input").fill("abc");
  await page.getByRole("button", { name: "仅填入本次验证框" }).click();
  await expect(page.locator(".task-request [role=alert]")).toContainText(
    "4 至 10",
  );
  expect(fixture.answers).toHaveLength(0);
  const sample = "056671";
  await page.locator(".task-request input").fill(sample);
  await page.getByRole("button", { name: "仅填入本次验证框" }).click();
  await expect(page.locator(".task-request")).toHaveCount(0);
  await expect(page.locator(".file-card")).toContainText("下载成果文件");
  const download = page.waitForEvent("download");
  await page.locator(".file-card").click();
  expect((await download).suggestedFilename()).toBe("订单表.csv");
  expect(fixture.sent).toHaveLength(0);
  expect(fixture.answers).toEqual([{ decision: "submit", value: sample }]);
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
  ).not.toContain(sample);
  await expect(page.locator(".message-log")).not.toContainText(sample);
});

test("manual handoff never sends a typed phone number, group files need confirmation and expired requests close", async ({
  page,
}) => {
  const fixture = await chatFixture(page, "group");
  fixture.interaction = { kind: "phone", expires: Date.now() + 90000 };
  await page.goto("/");
  const open = page.locator(".chat-pane .task-requests button");
  await open.click();
  const detail = page.locator(".task-request");
  await expect(detail).toContainText("发起人甲");
  await expect(detail).toContainText("电脑所有人乙");
  await detail.locator("input").fill("123456");
  await detail.getByText("我已在电脑上完成").click();
  await expect(detail).toHaveCount(0);
  expect(fixture.answers).toEqual([{ decision: "manual" }]);
  fixture.interaction = { kind: "file", expires: Date.now() + 90000 };
  await page.reload();
  await open.click();
  await expect(detail).toContainText("群内所有成员都能下载");
  await expect(detail).toContainText("报表.csv");
  await detail.getByText("拒绝本次请求").click();
  await expect(detail).toHaveCount(0);
  expect(fixture.answers.at(-1)).toEqual({ decision: "cancel" });
  fixture.interaction = { kind: "question", expires: Date.now() + 90000 };
  await page.clock.install();
  await page.reload();
  await open.click();
  await expect(detail).toBeVisible();
  await page.clock.fastForward(100000);
  await expect(detail).toHaveCount(0);
  expect(fixture.answers).toHaveLength(2);
});

for (const width of [1280, 390]) {
  test(
    "work sessions panel keeps group memory, agent selection and approvals scoped at " +
      width +
      "px",
    async ({ page }) => {
      const f = await chatFixture(page, "group");
      const base = {
        ...target,
        channelId: "fixture",
        isOwner: true,
        approvalVersion: 1,
        autoApprove: true,
      };
      const edge = {
        fromAgentId: base.agentId,
        fromAgentName: base.agentName,
        fromGrantVersion: 2,
        version: 0,
        enabled: false,
        autoApprove: false,
        canAutoApprove: false,
      };
      const qoder = {
        ...base,
        agentId: "agent-qoder",
        agentName: "Qoder",
        autoApprove: false,
        handoffs: [edge],
      };
      f.targets = [base, qoder];
      let selected = "default",
        notes = "",
        shared = "原始项目记忆",
        version = 10,
        compactions = 0;
      const requests: Record<string, unknown>[] = [];
      const changes: Record<string, unknown>[] = [];
      await page.route("**/api/work-sessions*", (route) => {
        const req = route.request();
        const body =
          req.method() === "POST"
            ? req.postDataJSON()
            : Object.fromEntries(new URL(req.url()).searchParams);
        const second = body.agentId === qoder.agentId;
        if (req.method() === "POST") {
          requests.push(body);
          if (body.action === "select") selected = body.id;
          if (body.action === "save") {
            notes = body.notes;
            shared = body.sharedNotes;
          }
          if (body.action === "compact") compactions++;
          version++;
        }
        const record = {
          updated: Date.now(),
          native: false,
          linked: false,
          stale: false,
          notes: "",
          summary: "",
          turns: 8,
          compactCount: 0,
        };
        return route.fulfill({
          json: {
            currentId: second ? selected : "default",
            revision: version,
            group: true,
            canEditShared: true,
            canEditPersonal: false,
            personalNotes: "",
            sharedNotes: shared,
            sessions: [
              {
                ...record,
                id: "default",
                title: second ? "Qoder 默认会话" : "Codex 开发会话",
              },
              ...(second
                ? [
                    {
                      ...record,
                      id: "tests",
                      title: "客户端回归测试",
                      notes,
                      summary: compactions ? "已完成测试用例整理" : "",
                      compactCount: compactions,
                    },
                  ]
                : []),
            ],
          },
        });
      });
      await page.route("**/api/computer/targets/auto-approve", (route) => {
        const change = route.request().postDataJSON();
        changes.push(change);
        qoder.autoApprove = change.enabled;
        qoder.approvalVersion++;
        edge.canAutoApprove = qoder.autoApprove;
        return route.fulfill({ json: qoder });
      });
      await page.route("**/api/computer/targets/handoff", (route) => {
        const change = route.request().postDataJSON();
        changes.push(change);
        edge.version++;
        edge.enabled = change.enabled;
        edge.autoApprove = change.autoApprove;
        return route.fulfill({ json: qoder });
      });
      await page.setViewportSize({ width, height: 820 });
      await page.goto("/");
      if (width < 700) await page.locator(".conversation").first().click();
      await expect(chooser(page)).toContainText("群聊讨论");
      await page.getByRole("button", { name: "工作会话", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "工作会话" });
      const fits = async () => {
        const metrics = await dialog.evaluate((el) => {
          const body = el.querySelector(".wk-body")!;
          const bounds = el.getBoundingClientRect();
          return {
            fits:
              bounds.left >= 0 &&
              bounds.top >= 0 &&
              bounds.right <= innerWidth + 1 &&
              bounds.bottom <= innerHeight + 1,
            overflow: Math.max(
              el.scrollWidth - el.clientWidth,
              body.scrollWidth - body.clientWidth,
              document.documentElement.scrollWidth - innerWidth,
            ),
          };
        });
        expect(metrics.fits).toBe(true);
        expect(metrics.overflow).toBeLessThanOrEqual(1);
      };
      const button = (name: string) =>
        dialog.getByRole("button", { name, exact: true });
      const agents = dialog.getByRole("combobox", { name: "智能体" });
      await expect(
        dialog.getByRole("button", { name: /^Codex 开发会话/ }),
      ).toBeVisible();
      await agents.selectOption("agent-qoder");
      await expect(
        dialog.getByRole("button", { name: /^Qoder 默认会话/ }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("combobox", { name: "执行范围" }),
      ).toHaveValue("office");
      await dialog.getByRole("button", { name: /客户端回归测试/ }).click();
      await expect(
        dialog.getByRole("button", { name: /客户端回归测试/ }),
      ).toBeDisabled();
      await expect(button("@Qoder 继续")).toBeEnabled();
      await fits();
      await button("记忆").click();
      await expect(dialog.getByLabel("会话名称")).toHaveValue("客户端回归测试");
      await expect(dialog.getByText(/个人偏好/)).toHaveCount(0);
      const sessionNote = dialog.getByLabel("本次会话的需求与约定");
      const project = dialog.getByLabel("项目共享记忆");
      await expect(project).toHaveValue("原始项目记忆");
      await sessionNote.fill("验证手动审批及多人协作");
      await project.fill("每次发布前运行全部测试");
      await expect(button("整理摘要")).toBeDisabled();
      await button("保存记忆").click();
      await expect(button("整理摘要")).toBeEnabled();
      await button("整理摘要").click();
      await expect(dialog.getByText("已完成测试用例整理")).toBeVisible();
      expect(requests.map((req) => req.action)).toEqual([
        "select",
        "save",
        "compact",
      ]);
      for (const [i, req] of requests.entries())
        expect(req).toMatchObject({
          channelId: "fixture",
          agentId: "agent-qoder",
          workspaceId: "office",
          id: "tests",
          revision: 10 + i,
        });
      expect(requests[1]).not.toHaveProperty("personalNotes");
      await fits();
      await agents.selectOption("agent-codex");
      await expect(dialog.getByLabel("会话名称")).toHaveValue("Codex 开发会话");
      await expect(sessionNote).toHaveValue("");
      await expect(project).toHaveValue("每次发布前运行全部测试");
      await agents.selectOption("agent-qoder");
      await expect(sessionNote).toHaveValue("验证手动审批及多人协作");
      await button("会话").click();
      await button("协作与审批").click();
      const toggle = dialog.getByRole("switch", { name: "自动审批" });
      await expect(toggle).not.toBeChecked();
      const handoff = dialog.getByRole("combobox", { name: /Codex → Qoder/ });
      await expect(handoff.locator("option[value=auto]")).toBeDisabled();
      const prompt = page.getByRole("dialog", { name: "开启自动审批？" });
      await toggle.click();
      await expect(prompt).toContainText("Qoder · 本群");
      expect(await prompt.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await prompt.getByRole("button", { name: "取消" }).click();
      await expect(toggle).not.toBeChecked();
      await handoff.selectOption("manual");
      const manual = page.getByRole("dialog", { name: "允许转交任务？" });
      await expect(manual).toContainText("Codex → Qoder");
      await manual.getByRole("button", { name: "取消" }).click();
      await expect(handoff).toHaveValue("off");
      expect(changes).toHaveLength(0);
      await toggle.click();
      await prompt.getByRole("button", { name: "开启自动审批" }).click();
      await expect(toggle).toBeChecked();
      await expect(handoff.locator("option[value=auto]")).toBeEnabled();
      await handoff.selectOption("auto");
      const transfer = page.getByRole("dialog", { name: "自动审批转交的任务？" });
      await expect(transfer).toContainText("Codex → Qoder");
      await transfer.screenshot({ path: test.info().outputPath("handoff.png") });
      await transfer.getByRole("button", { name: "开启自动审批" }).click();
      await expect(handoff).toHaveValue("auto");
      expect(changes).toHaveLength(2);
      for (const entry of changes)
        expect(entry).toMatchObject({
          channelId: "fixture",
          agentId: "agent-qoder",
          workspaceId: "office",
          grantVersion: 2,
          enabled: true,
          confirmAutoApprove: true,
        });
      expect(changes[0]).toMatchObject({ approvalVersion: 1 });
      expect(changes[1]).toMatchObject({
        fromAgentId: "agent-codex",
        fromGrantVersion: 2,
        confirmHandoff: true,
        autoApprove: true,
        version: 0,
      });
      await handoff.selectOption("manual");
      await manual.getByRole("button", { name: "允许转交" }).click();
      await expect(handoff).toHaveValue("manual");
      expect(changes[2]).toMatchObject({
        confirmAutoApprove: false, autoApprove: false, confirmHandoff: true, version: 1,
      });
      await handoff.selectOption("off");
      await expect(handoff).toHaveValue("off");
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      expect(changes).toHaveLength(5);
      await fits();
      await button("@Qoder 继续").click();
      await expect(dialog).toHaveCount(0);
      await expect(chooser(page)).toHaveAccessibleName(/Qoder/);
      await expect(page.getByLabel("消息输入框")).toHaveValue(/@Qoder/);
      expect(f.sent).toHaveLength(0);
    },
  );
}
