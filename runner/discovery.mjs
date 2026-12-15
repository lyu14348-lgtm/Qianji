import { access, stat, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join, isAbsolute, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { providerCatalog } from "./provider-catalog.mjs";
import { providerLaunch, resolveProviderLauncher } from "./provider-launch.mjs";
import { normalizeAntigravityQuota } from "./providers/antigravity.mjs";
import { discoverAcp } from "./providers/acp.mjs";
import { CodexAdapter } from "./providers/codex.mjs";
import { discoverQoder } from "./providers/qoder.mjs";
import { providerEnvironment } from "./environment.mjs";

const execute = promisify(execFile);
const names = Object.fromEntries(
  providerCatalog.map((p) => [
    p.id,
    process.platform === "win32"
      ? [p.command + ".exe", p.command + ".cmd", p.command]
      : [p.command],
  ]),
);
names.cursor =
  process.platform === "win32"
    ? ["cursor-agent.exe", "cursor-agent.cmd", "agent.exe", "agent.cmd"]
    : ["cursor-agent", "agent"];
names.qoder =
  process.platform === "win32"
    ? [
        "qodercli.exe",
        "qoder.exe",
        "qodercli.cmd",
        "qoder.cmd",
        "qodercli",
        "qoder",
      ]
    : ["qodercli", "qoder"];
async function installationDirectories(provider, env) {
  const dirs = [];
  const home = env.USERPROFILE || env.HOME,
    local = env.LOCALAPPDATA,
    roaming = env.APPDATA;
  if (home)
    dirs.push(
      join(home, ".local", "bin"),
      join(home, ".cargo", "bin"),
      join(home, ".bun", "bin"),
    );
  if (home && provider === "qoder")
    dirs.push(join(home, ".qoder", "bin", "qodercli"));
  if (roaming) dirs.push(join(roaming, "npm"));
  if (local) {
    dirs.push(
      join(local, "Microsoft", "WinGet", "Links"),
      join(local, "Programs", provider, "bin"),
    );
    if (provider === "antigravity") dirs.push(join(local, "agy", "bin"));
    if (provider === "codex") {
      const base = join(local, "OpenAI", "Codex", "bin");
      try {
        for (const d of (await readdir(base, { withFileTypes: true }))
          .filter((d) => d.isDirectory())
          .sort((a, b) => b.name.localeCompare(a.name))
          .slice(0, 30))
          dirs.push(join(base, d.name));
      } catch {}
      dirs.push(join(local, "Programs", "Codex", "bin"));
    }
  }
  return dirs;
}
export async function findProvider(
  provider,
  {
    path = process.env.PATH || "",
    override,
    env = process.env,
    includeKnownLocations = path === (process.env.PATH || ""),
  } = {},
) {
  if (!names[provider]) throw new Error("PROVIDER_UNKNOWN");
  const paths = override
    ? [override]
    : [
        ...path.split(delimiter).filter(Boolean),
        ...(includeKnownLocations
          ? await installationDirectories(provider, env)
          : []),
      ].flatMap((dir) => names[provider].map((name) => join(dir, name)));
  for (const candidate of paths) {
    if (!candidate || !isAbsolute(candidate)) continue;
    try {
      await access(
        candidate,
        process.platform === "win32" ? constants.F_OK : constants.X_OK,
      );
      if ((await stat(candidate)).isFile()) {
        const launch = await resolveProviderLauncher(resolve(candidate));
        if (launch) return launch;
      }
    } catch {
      /* Not installed at this candidate */
    }
  }
  return null;
}
export async function discoverProvider(
  provider,
  { command, timeoutMs = 12000 } = {},
) {
  const capturedAt = new Date().toISOString();
  const executable = await findProvider(provider, { override: command });
  if (!executable)
    return {
      provider,
      status: "not_installed",
      plan: null,
      models: [],
      quota: [],
      capturedAt,
      reason: "CLI未安装或不在已登记的可执行程序路径中",
      allowExtraCost: false,
    };
  let version = null;
  try {
    const launch = providerLaunch(executable, ["--version"]);
    const result = await execute(launch.command, launch.args, {
      timeout: 4000,
      windowsHide: true,
      maxBuffer: 16384,
      shell: false,
      env: providerEnvironment(),
    });
    version = result.stdout.trim().slice(0, 100);
  } catch {
    /* Version metadata alone is not connection success */
  }
  if (["antigravity", "qwen", "kimi", "deepseek"].includes(provider)) {
    try {
      if (provider === "antigravity") {
        const authLaunch = providerLaunch(executable, ["login", "--status"]);
        try {
          await execute(authLaunch.command, authLaunch.args, {
            timeout: timeoutMs,
            windowsHide: true,
            maxBuffer: 16384,
            shell: false,
            env: providerEnvironment(),
          });
        } catch (e) {
          if (e.code === 1)
            throw Object.assign(new Error("AUTH_REQUIRED"), {
              code: "AUTH_REQUIRED",
            });
          throw e;
        }
      }
      // agy may acknowledge session/new before the model list is available.
      // Retry only read-only discovery, never an actual prompt or tool call.
      const probe = () =>
        discoverAcp(provider, { command: executable, timeoutMs });
      let snapshot;
      try {
        snapshot = await probe();
      } catch (error) {
        if (provider !== "antigravity" || error.code !== "AUTH_REQUIRED")
          throw error;
        // Explicit login --status succeeded, so this session error is ambiguous.
      }
      if (provider === "antigravity" && !snapshot?.models?.length) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        try {
          snapshot = await probe();
        } catch (error) {
          if (error.code === "AUTH_REQUIRED")
            throw new Error("ACP_SESSION_UNAVAILABLE");
          throw error;
        }
        if (!snapshot.models.length) throw new Error("ACP_MODELS_UNAVAILABLE");
      }
      const result = { ...snapshot, version };
      if (provider === "antigravity") {
        try {
          const launch = providerLaunch(executable, ["usage", "--json"]);
          const usage = await execute(launch.command, launch.args, {
            timeout: timeoutMs,
            windowsHide: true,
            maxBuffer: 262144,
            shell: false,
            env: providerEnvironment(),
          });
          result.quota = normalizeAntigravityQuota(JSON.parse(usage.stdout));
          result.quotaError = null;
        } catch {
          result.quotaError = "USAGE_UNAVAILABLE";
        }
      }
      return result;
    } catch (e) {
      return {
        provider,
        status:
          e.code === "AUTH_REQUIRED" ? "login_required" : "connection_failed",
        version,
        plan: null,
        models: [],
        quota: [],
        capturedAt,
        allowExtraCost: false,
        reason:
          e.message === "ACP_MODELS_UNAVAILABLE"
            ? "CLI 已登录，尚未返回可用模型。请稍后刷新。"
            : e.message === "ACP_SESSION_UNAVAILABLE"
              ? "CLI 已登录，服务暂时未能建立会话。请检查服务可用性。"
              : "CLI 已找到；协议连接未完成，请检查版本或官方登录状态。",
      };
    }
  }
  if (provider === "qoder") {
    try {
      return {
        ...(await discoverQoder({ command: executable, timeoutMs })),
        version,
      };
    } catch (e) {
      return {
        provider,
        status:
          e.code === "AUTH_REQUIRED"
            ? "login_required"
            : e.code === "REQUEST_TIMEOUT" || e.killed
              ? "timeout"
              : "connection_failed",
        version,
        plan: null,
        models: [],
        quota: [],
        capturedAt,
        allowExtraCost: false,
        reason:
          "Qoder CLI 已找到；官方状态或 ACP 连接未完成，请检查版本与登录状态。",
      };
    }
  }
  if (provider === "claude") {
    try {
      const launch = providerLaunch(executable, ["auth", "status"]);
      const response = await execute(launch.command, launch.args, {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 65536,
        shell: false,
        env: providerEnvironment(),
      });
      const auth = JSON.parse(response.stdout);
      return {
        provider,
        status:
          auth.loggedIn === false || auth.authMethod === "none"
            ? "login_required"
            : auth.authMethod === "claude.ai"
              ? "authenticated_subscription"
              : "authenticated_other",
        version,
        plan:
          typeof auth.subscriptionType === "string"
            ? auth.subscriptionType
            : null,
        models: [],
        quota: [],
        capturedAt,
        source: "official_cli_status",
        allowExtraCost: false,
        reason: "账号状态来自官方 CLI；未公开的模型与额度显示为未知。",
      };
    } catch {
      return {
        provider,
        status: "configuration_required",
        version,
        plan: null,
        models: [],
        quota: [],
        capturedAt,
        allowExtraCost: false,
        reason:
          "CLI 已找到，请在本机完成官方登录；账号读取失败时不推测登录或额度。",
      };
    }
  }
  if (provider !== "codex")
    return {
      provider,
      status: "adapter_pending",
      version,
      plan: null,
      models: [],
      quota: [],
      capturedAt,
      reason: "已找到CLI，实际传输适配与安全能力尚待验证",
      allowExtraCost: false,
    };
  const adapter = new CodexAdapter({ command: executable, timeoutMs });
  try {
    return { ...(await adapter.discover()), version };
  } catch (e) {
    return {
      provider,
      status: e.code === "REQUEST_TIMEOUT" ? "timeout" : "connection_failed",
      version,
      plan: null,
      models: [],
      quota: [],
      capturedAt,
      errorCode: e.code,
      allowExtraCost: false,
    };
  } finally {
    await adapter.close();
  }
}
