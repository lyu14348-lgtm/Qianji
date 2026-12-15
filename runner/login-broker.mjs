import { randomUUID } from "node:crypto";
import { findProvider } from "./discovery.mjs";
import { CodexAdapter } from "./providers/codex.mjs";

/** Private transient device-code handoffs. Never stores passwords, codes, or auth tokens. */
export class LoginBroker {
  constructor({ factory, clock = Date.now } = {}) {
    this.flows = new Map();
    this.clock = clock;
    this.factory =
      factory ||
      (async () => {
        const command = await findProvider("codex");
        if (!command) throw new Error("CLI_NOT_INSTALLED");
        return new CodexAdapter({ command });
      });
  }
  safe(flow) {
    return {
      id: flow.id,
      status: flow.status,
      expires: flow.expires,
      ...(flow.status === "waiting"
        ? { verificationUrl: flow.verificationUrl, userCode: flow.userCode }
        : {}),
    };
  }
  async start(userId) {
    if (this.startPromise) {
      if (this.startUser !== userId) throw new Error("PROFILE_BUSY");
      return this.startPromise;
    }
    this.startUser = userId;
    this.startPromise = this.begin(userId);
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
      this.startUser = null;
    }
  }
  async begin(userId) {
    for (const [id, flow] of this.flows) {
      if (
        flow.expires < this.clock() &&
        !["starting", "waiting", "verifying"].includes(flow.status)
      )
        this.flows.delete(id);
      if (["starting", "waiting", "verifying"].includes(flow.status)) {
        if (flow.userId !== userId || flow.status === "starting")
          throw new Error("PROFILE_BUSY");
        return this.safe(flow);
      }
    }
    const adapter = await this.factory();
    const flow = {
      id: randomUUID(),
      userId,
      status: "starting",
      expires: this.clock() + 600000,
      adapter,
    };
    this.flows.set(flow.id, flow);
    try {
      await adapter.connect();
      adapter.rpc.on("notification", async (notification) => {
        if (
          notification.method !== "account/login/completed" ||
          flow.status !== "waiting"
        )
          return;
        if (
          notification.params?.loginId &&
          notification.params.loginId !== flow.vendorId
        )
          return;
        if (notification.params?.success !== true) {
          flow.status = "failed";
          await this.finish(flow);
          return;
        }
        flow.status = "verifying";
        try {
          const current = await adapter.discover();
          if (flow.status === "verifying")
            flow.status =
              current.status === "authenticated_subscription"
                ? "succeeded"
                : "failed";
        } catch {
          if (flow.status === "verifying") flow.status = "failed";
        }
        await this.finish(flow);
      });
      const result = await adapter.startDeviceLogin();
      const url = new URL(result.verificationUrl);
      if (
        result.type !== "chatgptDeviceCode" ||
        url.protocol !== "https:" ||
        !["auth.openai.com", "chatgpt.com"].includes(url.hostname) ||
        url.username ||
        url.password ||
        typeof result.userCode !== "string" ||
        result.userCode.length > 100
      )
        throw new Error("LOGIN_PROTOCOL_INVALID");
      Object.assign(flow, {
        status: "waiting",
        verificationUrl: url.href,
        userCode: result.userCode,
        vendorId: result.loginId,
      });
      flow.timer = setTimeout(async () => {
        if (["waiting", "verifying"].includes(flow.status)) {
          flow.status = "expired";
          await adapter.cancelLogin(flow.vendorId);
          await this.finish(flow);
        }
      }, 600000);
      flow.timer.unref();
      return this.safe(flow);
    } catch {
      flow.status = "failed";
      await this.finish(flow);
      throw new Error("LOGIN_START_FAILED");
    }
  }
  get(id, userId) {
    const flow = this.flows.get(id);
    if (!flow || flow.userId !== userId) return null;
    return this.safe(flow);
  }
  async finish(flow) {
    clearTimeout(flow.timer);
    delete flow.userCode;
    delete flow.verificationUrl;
    await flow.adapter.close();
  }
  async cancel(id, userId) {
    const flow = this.flows.get(id);
    if (!flow || flow.userId !== userId) return null;
    flow.status = "cancelled";
    await flow.adapter.cancelLogin(flow.vendorId);
    await this.finish(flow);
    return this.safe(flow);
  }
  async close() {
    for (const flow of this.flows.values())
      await this.cancel(flow.id, flow.userId);
    this.flows.clear();
  }
}
