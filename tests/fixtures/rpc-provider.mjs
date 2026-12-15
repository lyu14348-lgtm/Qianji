import { createInterface } from "node:readline";
const input = createInterface({ input: process.stdin });
const mode = process.argv[2];
input.on("line", (line) => {
  const f = JSON.parse(line);
  const send = (result) =>
    process.stdout.write(JSON.stringify({ id: f.id, result }) + "\n");
  if (mode === "malformed") {
    process.stdout.write("not json\n");
    return;
  }
  if (mode === "large") {
    process.stdout.write("x".repeat(10000));
    return;
  }
  if (mode === "timeout") return;
  if (f.method === "initialize")
    return send({ userAgent: "fixture", platformOs: "test" });
  if (f.method === "account/read")
    return send({
      account: {
        type: "chatgpt",
        planType: "plus",
        email: "never-store@example.invalid",
      },
      userId: "opaque-user-fixture",
      workspaceRouting: { chatgptAccountId: "opaque-workspace-fixture" },
      requiresOpenaiAuth: false,
      secret: "SHOULD_NOT_SURVIVE",
    });
  if (f.method === "model/list")
    return send({
      data: [
        {
          id: "balanced-fixture",
          model: "balanced-fixture",
          displayName: "Balanced fixture",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
      nextCursor: null,
    });
  if (f.method === "account/login/start") {
    send({
      type: "chatgptDeviceCode",
      loginId: "fixture-login",
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "FIXTURE-ONLY",
    });
    if (mode !== "login-wait")
      setTimeout(
        () =>
          process.stdout.write(
            JSON.stringify({
              method: "account/login/completed",
              params: { loginId: "fixture-login", success: true },
            }) + "\n",
          ),
        80,
      );
    return;
  }
  if (f.method === "account/rateLimits/read")
    return send({
      rateLimitsByLimitId: {
        shared: {
          limitName: "shared",
          primary: {
            usedPercent: 35,
            windowDurationMins: 300,
            resetsAt: 1800000000,
          },
          secondary: {
            usedPercent: 20,
            windowDurationMins: 10080,
            resetsAt: 1800000200,
          },
          planType: "plus",
          credits: { hasCredits: false, unlimited: false, balance: null },
        },
      },
    });
  if (f.id !== undefined) send({ ok: true });
});
