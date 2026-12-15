import { createHash } from "node:crypto";
import { StdioRpc, RpcFailure } from "../rpc.mjs";
import { providerEnvironment } from "../environment.mjs";

const percent = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
function normalizeWindow(value) {
  if (!value || typeof value !== "object") return null;
  const used = percent(value.usedPercent);
  return {
    usedPercent: used,
    remainingPercent: used === null ? null : 100 - used,
    windowMinutes: Number.isFinite(value.windowDurationMins)
      ? value.windowDurationMins
      : null,
    resetsAt:
      Number.isFinite(value.resetsAt) &&
      value.resetsAt >= 0 &&
      value.resetsAt <= 8640000000000
        ? new Date(value.resetsAt * 1000).toISOString()
        : null,
  };
}
export function normalizeCodexQuota(value) {
  const map = value?.rateLimitsByLimitId;
  const inputs =
    map && typeof map === "object"
      ? Object.entries(map)
      : value?.rateLimits
        ? [[value.rateLimits.limitId || "default", value.rateLimits]]
        : [];
  return inputs
    .filter(
      ([, pool]) => pool && typeof pool === "object" && !Array.isArray(pool),
    )
    .map(([id, pool]) => ({
      id,
      name: typeof pool.limitName === "string" ? pool.limitName : id,
      primary: normalizeWindow(pool.primary),
      secondary: normalizeWindow(pool.secondary),
      plan: typeof pool.planType === "string" ? pool.planType : null,
      credits: pool.credits
        ? {
            hasCredits: pool.credits.hasCredits === true,
            unlimited: pool.credits.unlimited === true,
            balance:
              typeof pool.credits.balance === "string"
                ? pool.credits.balance
                : null,
          }
        : null,
    }));
}
export class CodexAdapter {
  constructor({
    command,
    args = ["app-server", "--listen", "stdio://"],
    cwd,
    env,
    timeoutMs,
  } = {}) {
    this.command = command;
    this.args = args;
    this.options = {
      cwd,
      env: providerEnvironment(env || process.env),
      timeoutMs,
    };
    this.rpc = null;
  }
  async connect() {
    if (this.rpc && !this.rpc.closed) return;
    this.rpc = new StdioRpc(this.command, this.args, this.options);
    // Discovery does not approve commands, initiate auth, or expose credential refresh tokens.
    this.rpc.on("request", (frame) =>
      this.rpc.rejectRequest(
        frame.id,
        -32601,
        "只读发现连接不处理认证或执行请求",
      ),
    );
    this.server = await this.rpc.request("initialize", {
      clientInfo: {
        name: "three_body_problem",
        title: "Qianji",
        version: "0.8.0",
      },
      capabilities: { experimentalApi: true },
    });
    this.rpc.notify("initialized");
  }
  async discover() {
    const capturedAt = new Date().toISOString();
    try {
      await this.connect();
      const account = await this.rpc.request("account/read", {
        refreshToken: false,
      });
      const auth = account.account
        ? account.account.type === "chatgpt"
          ? "authenticated_subscription"
          : "authenticated_other"
        : "login_required";
      const rawIdentity =
        account.userId && account.workspaceRouting?.chatgptAccountId
          ? `${account.userId}:${account.workspaceRouting.chatgptAccountId}`
          : null;
      const accountRef = rawIdentity
        ? "acct_" +
          createHash("sha256")
            .update("codex:" + rawIdentity)
            .digest("hex")
        : null;
      const models = [];
      let cursor = null;
      let modelError = null;
      try {
        for (let page = 0; page < 20; page++) {
          const result = await this.rpc.request("model/list", {
            limit: 100,
            includeHidden: false,
            cursor,
          });
          for (const m of result.data || [])
            models.push({
              id: m.id,
              model: m.model || m.id,
              name: m.displayName || m.id,
              isDefault: m.isDefault === true,
              efforts: m.supportedReasoningEfforts || [],
              defaultEffort: m.defaultReasoningEffort || null,
            });
          if (!result.nextCursor) break;
          cursor = result.nextCursor;
        }
      } catch (e) {
        modelError = e.code || "DISCOVERY_FAILED";
      }
      let quota = [];
      let quotaError = null;
      if (auth === "authenticated_subscription")
        try {
          quota = normalizeCodexQuota(
            await this.rpc.request("account/rateLimits/read", {}),
          );
        } catch (e) {
          quotaError = e.code || "DISCOVERY_FAILED";
        }
      return {
        provider: "codex",
        transport: "app-server-stdio",
        status: auth,
        plan: account.account?.planType || null,
        accountRef,
        models,
        quota,
        capturedAt,
        modelError,
        quotaError,
        source: "official_app_server",
        capabilities: {
          discovery: "verified",
          execution: "unverified",
          approvals: "unverified",
          toolBridge: "unverified",
          nativeDelegation: "unverified",
        },
        allowExtraCost: false,
        authType: account.account?.type || null,
      };
    } catch (e) {
      throw new RpcFailure(
        e.code || "DISCOVERY_FAILED",
        "Codex连接或能力读取失败",
      );
    }
  }
  async close() {
    await this.rpc?.close();
  }
  async startDeviceLogin() {
    await this.connect();
    return this.rpc.request("account/login/start", {
      type: "chatgptDeviceCode",
    });
  }
  async cancelLogin(loginId) {
    if (this.rpc && !this.rpc.closed)
      await this.rpc
        .request("account/login/cancel", { loginId })
        .catch(() => {});
  }
}
