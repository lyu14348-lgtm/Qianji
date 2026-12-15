import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { providerLaunch } from "../provider-launch.mjs";
import { providerEnvironment } from "../environment.mjs";
import { discoverAcp } from "./acp.mjs";

/** Only status and ACP discovery: no prompt, tool grant, credential copying or paid fallback. */
export async function discoverQoder({
  command,
  timeoutMs = 12000,
  execute = promisify(execFile),
  discover = discoverAcp,
} = {}) {
  const launch = providerLaunch(command, ["status", "-o", "json"]);
  const response = await execute(launch.command, launch.args, {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 65536,
    shell: false,
    env: providerEnvironment(),
  });
  const status = JSON.parse(response.stdout);
  if (typeof status?.logged_in !== "boolean")
    throw new Error("QODER_STATUS_SCHEMA_UNSUPPORTED");
  if (!status.logged_in)
    return {
      provider: "qoder",
      status: "login_required",
      plan: null,
      models: [],
      quota: [],
      capturedAt: new Date().toISOString(),
      source: "official_cli_status",
      allowExtraCost: false,
      reason: "Qoder CLI 已安装；请在本机通过 qodercli login 完成官方登录。",
    };
  // The CLI status contains personal identity fields; none are returned or uploaded.
  const result = await discover("qoder", { command, timeoutMs });
  return {
    ...result,
    membershipAuthVerified:
      status.auth_source === "local" &&
      status.login_method === "browser" &&
      status.allow_byok === 0,
    quotaError: null,
    reason:
      "Qoder 官方登录与 ACP 已验证；套餐和剩余额度未由此接口提供，显示为未知。",
  };
}
