import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { hostname, release } from "node:os";
import { realpath, stat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDeviceConfig, saveDeviceConfig } from "./vault.mjs";
import { providerIds } from "./provider-catalog.mjs";
import { discoverProvider } from "./discovery.mjs";
import { RunJournal } from "./journal.mjs";
import { RunWorker } from "./worker.mjs";
import { readCliIcon } from "./cli-metadata.mjs";
import { createLaunchFactory, compileLaunchPolicy } from "./launch-policy.mjs";
import { RunnerMaintenance } from "./maintenance.mjs";
import { BackupReceiver, validateBackupDirectory } from "./backup-receiver.mjs";
import {
  normalizeVerificationProfile,
  verificationFileHash,
  verificationProfileHash,
  verifyTrustedInputs,
  publicVerificationProfile,
} from "./verification-profile.mjs";

const configPath = resolve(
  process.env.TB_RUNNER_CONFIG || "runner-state/device.json",
);
export function coordinatorUrl(value) {
  const u = new URL(value);
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/")
    throw new Error("请输入不带凭据或路径的协调服务地址");
  if (
    u.protocol !== "https:" &&
    !(
      u.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
    )
  )
    throw new Error("远程执行端必须使用HTTPS；HTTP仅限本机回环");
  return u.origin;
}
export async function runnerRequest(config, path, body) {
  const response = await fetch(config.server + "/api/runner" + path, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: {
      "Content-Type": "application/json",
      ...(config.token ? { Authorization: "Bearer " + config.token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) {
    const e = new Error(value.error || "执行端连接失败");
    e.status = response.status;
    throw e;
  }
  return value;
}
async function pair() {
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    const server = coordinatorUrl(
      (
        await terminal.question(
          "协调服务地址（本机开发默认为 http://127.0.0.1:4318）：",
        )
      ).trim() || "http://127.0.0.1:4318",
    );
    const code = (await terminal.question("一次性配对口令：")).trim();
    const name = (await terminal.question("电脑名称：")).trim() || hostname();
    const result = await runnerRequest({ server }, "/pair", {
      code,
      name,
      platform: process.platform,
      release: release(),
    });
    await saveDeviceConfig(configPath, {
      server,
      token: result.token,
      deviceId: result.deviceId,
      epoch: result.epoch,
    });
    console.log(
      "配对完成；令牌已受当前系统用户保护。可运行 npm run runner:start。",
    );
  } finally {
    terminal.close();
  }
}
async function backupReceiver() {
  const config = await loadDeviceConfig(configPath),
    terminal = createInterface({ input: stdin, output: stdout });
  try {
    const input = (
      await terminal.question(
        "Encrypted backup directory (absolute path, outside project workspaces): ",
      )
    ).trim();
    const directory = await validateBackupDirectory(config, input);
    console.log(
      "This computer will receive encrypted platform backups. The server owner must also select it as the backup destination. Retention keeps 7 daily and 4 weekly recovery points.",
    );
    if ((await terminal.question("Type YES to enable: ")).trim() !== "YES")
      return;
    await saveDeviceConfig(configPath, {
      ...config,
      backupReceiver: { enabled: true, directory },
    });
    console.log(
      "Backup receiver configured. Restart the Runner to apply. No backup has been downloaded.",
    );
  } finally {
    terminal.close();
  }
}
async function workspace() {
  const config = await loadDeviceConfig(configPath);
  const channels = await runnerRequest(config, "/projects");
  if (!channels.length) throw new Error("没有可授权的项目群");
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    channels.forEach((c, i) => console.log(`${i + 1}. ${c.name}`));
    const index = Number(await terminal.question("选择项目群编号：")) - 1;
    if (!Number.isInteger(index) || !channels[index])
      throw new Error("项目编号无效");
    const input = (
      await terminal.question("授权给该项目的工作区绝对路径：")
    ).trim();
    if (!isAbsolute(input)) throw new Error("必须使用绝对路径");
    const path = await realpath(input);
    if (!(await stat(path)).isDirectory()) throw new Error("请选择真实目录");
    const name =
      (await terminal.question("工作区名称：")).trim() || "项目工作区";
    const registered = await runnerRequest(config, "/workspaces", {
      epoch: config.epoch,
      channelId: channels[index].id,
      path,
      name,
    });
    config.workspaces = {
      ...config.workspaces,
      [registered.id]: { path, channelId: channels[index].id },
    };
    await saveDeviceConfig(configPath, config);
    console.log("工作区位置已登记；执行隔离仍需验证，不授予整机权限。");
  } finally {
    terminal.close();
  }
}
async function provider() {
  const config = await loadDeviceConfig(configPath);
  const agents = await runnerRequest(config, "/agents");
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    agents.forEach((a, i) => console.log(`${i + 1}. ${a.name}`));
    const index = Number(await terminal.question("智能体编号：")) - 1;
    if (!agents[index]) throw new Error("无效的智能体编号");
    const selected = (
      await terminal.question("CLI可执行文件的绝对路径（不包含参数）：")
    ).trim();
    if (!isAbsolute(selected)) throw new Error("必须使用绝对路径");
    const executable = await realpath(selected);
    if (
      !(await stat(executable)).isFile() ||
      (process.platform === "win32" &&
        !executable.toLowerCase().endsWith(".exe"))
    )
      throw new Error("请选择原生可执行文件，不接受命令脚本");
    config.providers = {
      ...config.providers,
      [agents[index].id]: { executable, provider: agents[index].provider },
    };
    await saveDeviceConfig(configPath, config);
    const icon = await readCliIcon(executable);
    if (icon)
      await runnerRequest(config, "/agent-icons", {
        epoch: config.epoch,
        agentId: agents[index].id,
        icon,
      });
    console.log(
      "CLI位置已保存在此电脑；图标按本地清单读取。执行仍需协议与隔离验证。",
    );
  } finally {
    terminal.close();
  }
}
async function policy() {
  const config = await loadDeviceConfig(configPath),
    terminal = createInterface({ input: stdin, output: stdout });
  try {
    const workspaces = Object.entries(config.workspaces || {}),
      agents = Object.entries(config.providers || {});
    workspaces.forEach(([id, w], i) =>
      console.log(`${i + 1}. ${id}: ${w.path}`),
    );
    const selected =
      workspaces[
        Number(await terminal.question("选择本机已登记工作区编号：")) - 1
      ];
    agents.forEach(([id], i) => console.log(`${i + 1}. ${id}`));
    const agent =
      agents[Number(await terminal.question("选择已登记CLI成员编号：")) - 1];
    if (!selected || !agent || agent[1].provider !== "codex")
      throw new Error("当前执行工厂仅支持已登记的Codex");
    const registered = (await runnerRequest(config, "/workspaces")).find(
      (w) => w.id === selected[0],
    );
    if (!registered?.grantEnabled || !Number.isInteger(registered.grantVersion))
      throw new Error("请先在千机界面授权此工作区，再生成本机验证清单");
    const mode = (
      await terminal.question("隔离模式（mxc / elevated）：")
    ).trim();
    const compiled = compileLaunchPolicy({
      workspace: selected[1].path,
      executable: agent[1].executable,
      mode,
    });
    console.log(
      JSON.stringify(
        {
          workspaceId: selected[0],
          agentId: agent[0],
          policyVersion: registered.grantVersion,
          allowedModels: [],
          mode,
          report: {
            status: "pending",
            scope: "workspace",
            provider: "codex",
            mode,
            deviceId: config.deviceId,
            epoch: config.epoch,
            workspaceId: selected[0],
            workspaceHash: createHash("sha256")
              .update(selected[1].path)
              .digest("hex"),
            policyHash: compiled.policyHash,
            cliVersion: null,
            executableHash: createHash("sha256")
              .update(await readFile(agent[1].executable))
              .digest("hex"),
            accountRef: null,
            capturedAt: null,
            checks: {},
            providerExecutionVerified: false,
            toolBridgeVerified: false,
            nativeDelegationDisabled: false,
            approvalEscalationDenied: false,
          },
          exactLaunch: {
            executable: agent[1].executable,
            cwd: selected[1].path,
            args: compiled.args,
          },
        },
        null,
        2,
      ),
    );
    console.log(
      "以上仅为待验证清单，不是验证结果。完成真实本机隔离、工具桥和费用核对后，才可导入对应报告。",
    );
  } finally {
    terminal.close();
  }
}
async function admit() {
  const config = await loadDeviceConfig(configPath),
    terminal = createInterface({ input: stdin, output: stdout });
  try {
    const path = (
      await terminal.question("可信本机验证报告JSON的绝对路径：")
    ).trim();
    if (!isAbsolute(path) || (await stat(path)).size > 262144)
      throw new Error("报告路径或大小无效");
    const input = JSON.parse(await readFile(path, "utf8")),
      provider = config.providers?.[input.agentId],
      workspace = config.workspaces?.[input.workspaceId];
    if (
      !provider ||
      !workspace ||
      !Array.isArray(input.allowedModels) ||
      !input.allowedModels.length ||
      input.allowedModels.length > 100 ||
      !input.allowedModels.every(
        (m) => typeof m === "string" && m.length > 0 && m.length <= 200,
      )
    )
      throw new Error("报告须匹配本机登记的工作区、成员和允许模型");
    const binding = {
      enabled: true,
      provider: provider.provider,
      epoch: config.epoch,
      policyVersion: input.policyVersion,
      accountRef: input.report?.accountRef,
      cliVersion: input.report?.cliVersion,
      mode: input.mode,
      allowedModels: input.allowedModels,
      readable: input.readable || [],
      denied: input.denied || [],
      report: input.report,
      executableHash: createHash("sha256")
        .update(await readFile(provider.executable))
        .digest("hex"),
    };
    const candidate = structuredClone(config);
    candidate.launchBindings = {
      ...candidate.launchBindings,
      [input.workspaceId]: {
        ...candidate.launchBindings?.[input.workspaceId],
        [input.agentId]: binding,
      },
    };
    let snapshot;
    const prepare = createLaunchFactory({
      loadConfig: async () => candidate,
      discover: async (...args) => {
        snapshot = await discoverProvider(...args);
        return snapshot;
      },
    });
    // Validation discovers identity and capabilities but never invokes the returned execution closure.
    await prepare({
      deviceId: config.deviceId,
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      workspacePath: workspace.path,
      provider: provider.provider,
      model: binding.allowedModels[0],
      accountRef: binding.accountRef,
      policyVersion: binding.policyVersion,
      goal: "Validate local enrollment only",
      context: [],
    });
    if (
      !binding.allowedModels.every((id) =>
        snapshot.models.some((m) => m.id === id),
      )
    )
      throw new Error("允许模型包含当前目录不存在的模型");
    const answer = await terminal.question(
      `仅授权 ${workspace.path} 的 ${input.agentId}（${input.mode}），输入 YES 保存：`,
    );
    if (answer.trim() !== "YES") {
      console.log("未保存授权");
      return;
    }
    await saveDeviceConfig(configPath, candidate);
    await runnerRequest(candidate, "/snapshots", {
      epoch: candidate.epoch,
      snapshot,
    });
    const result = await runnerRequest(
      candidate,
      `/workspaces/${input.workspaceId}/isolation`,
      { epoch: candidate.epoch, report: binding.report },
    );
    if (!result.verified)
      throw new Error(
        "本机记录已保存，但服务端未认可此工作区报告；任务仍不可执行",
      );
    console.log(
      "本机限定授权已保存；每个任务启动前仍会重新核对账号、CLI和策略。",
    );
  } finally {
    terminal.close();
  }
}
async function verification() {
  const config = await loadDeviceConfig(configPath),
    terminal = createInterface({ input: stdin, output: stdout });
  try {
    const workspaces = Object.entries(config.workspaces || {});
    workspaces.forEach(([id, w], i) =>
      console.log(`${i + 1}. ${id}: ${w.path}`),
    );
    const selected =
      workspaces[Number(await terminal.question("选择本机工作区编号：")) - 1];
    if (!selected) throw new Error("无效的工作区编号");
    const path = (
      await terminal.question("电脑所有人预先准备的核验配置JSON绝对路径：")
    ).trim();
    if (!isAbsolute(path) || (await stat(path)).size > 262144)
      throw new Error("核验配置路径或大小无效");
    const input = JSON.parse(await readFile(path, "utf8"));
    if (Array.isArray(input.checks))
      for (const check of input.checks) {
        if (check.kind === "artifact_check") continue;
        if (!isAbsolute(check.executable) || !Array.isArray(check.inputs))
          throw new Error("核验程序与脚本必须使用绝对路径");
        check.executable = await realpath(check.executable);
        check.executableHash ??= await verificationFileHash(check.executable);
        check.inputs = await Promise.all(
          check.inputs.map(async (file) => {
            if (!isAbsolute(file.path))
              throw new Error("核验脚本必须使用绝对路径");
            return {
              ...file,
              path: await realpath(file.path),
              sha256: file.sha256 || (await verificationFileHash(file.path)),
            };
          }),
        );
      }
    const profile = normalizeVerificationProfile(input);
    await verifyTrustedInputs(profile, selected[1].path);
    console.log(JSON.stringify(publicVerificationProfile(profile), null, 2));
    for (const check of profile.checks)
      if (check.executable)
        console.log(
          `${check.id}: ${check.executable} (SHA256 ${check.executableHash}); trusted inputs: ${check.inputs.map((i) => i.path + " " + i.sha256).join(", ")}`,
        );
    if (
      (
        await terminal.question(
          "仅在隔离成果快照中执行以上固定检查，配置变更后需重新登记。输入 YES 保存：",
        )
      ).trim() !== "YES"
    ) {
      console.log("未保存核验配置");
      return;
    }
    const current = await runnerRequest(
      config,
      `/workspaces/${selected[0]}/verification-profile`,
    );
    await runnerRequest(
      config,
      `/workspaces/${selected[0]}/verification-profile`,
      {
        epoch: config.epoch,
        version: current.version,
        profile: publicVerificationProfile(profile),
      },
    );
    config.verificationProfiles = {
      ...config.verificationProfiles,
      [selected[0]]: {
        enabled: true,
        profile,
        profileHash: verificationProfileHash(profile),
      },
    };
    await saveDeviceConfig(configPath, config);
    console.log(
      "可信核验配置已登记；请由电脑所有人在群设置中启用，并选择是否自动采用通过的检查结果。未运行任何核验命令。",
    );
  } finally {
    terminal.close();
  }
}
async function run() {
  const config = await loadDeviceConfig(configPath);
  const worker = new RunWorker({
    epoch: config.epoch,
    journal: new RunJournal(join(dirname(configPath), "run-journal")),
    request: (path, body) => runnerRequest(config, path, body),
    prepareLaunch: createLaunchFactory({
      loadConfig: async () => {
        const current = await loadDeviceConfig(configPath);
        return {
          ...current,
          verificationDeniedPaths: [
            configPath,
            join(dirname(configPath), "run-journal"),
            resolve(
              process.env.CODEX_HOME ||
                join(
                  process.env.USERPROFILE ||
                    process.env.HOME ||
                    dirname(configPath),
                  ".codex",
                ),
            ),
            join(
              process.env.USERPROFILE ||
                process.env.HOME ||
                dirname(configPath),
              ".aws",
            ),
            join(
              process.env.USERPROFILE ||
                process.env.HOME ||
                dirname(configPath),
              ".ssh",
            ),
          ],
        };
      },
      verificationRoot: join(dirname(configPath), "verification"),
    }),
  });
  await worker.recover();
  let stopping = false;
  let failures = 0;
  const stop = () => {
    stopping = true;
    worker.stop();
    maintenance.stop();
    void backupReceiverWorker.stop();
  };
  const maintenance = new RunnerMaintenance({
    request: (path, body) => runnerRequest(config, path, body),
    epoch: config.epoch,
    onLost: stop,
    discover: async () => {
      const current = await loadDeviceConfig(configPath),
        snapshots = [];
      for (const [agentId, entry] of Object.entries(current.providers || {})) {
        const icon = await readCliIcon(entry.executable);
        if (icon) {
          try {
            await runnerRequest(config, "/agent-icons", {
              epoch: config.epoch,
              agentId,
              icon,
            });
          } catch (error) {
            // An unavailable or unowned catalog image must not suppress account/quota discovery.
            if ([401, 409].includes(error.status)) throw error;
            console.warn("CLI 图标暂未同步，会员状态读取继续。");
          }
        }
      }
      for (const provider of providerIds) {
        const command = Object.values(current.providers || {}).find(
          (entry) => entry.provider === provider,
        )?.executable;
        snapshots.push(await discoverProvider(provider, { command }));
      }
      return snapshots;
    },
  });
  const backupReceiverWorker = new BackupReceiver({
    loadConfig: () => loadDeviceConfig(configPath),
    request: (path, body) => runnerRequest(config, path, body),
  });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  console.log("执行端已启动；任务须通过本机工作区、账号、费用及隔离准入核对。");
  await maintenance.start();
  if (!stopping) backupReceiverWorker.start();
  try {
    while (!stopping) {
      try {
        failures = 0;
        if (maintenance.healthy) await worker.tick();
      } catch (e) {
        if (e.status === 401 || e.status === 409) {
          console.error("执行端身份或版本已失效，已停止连接。");
          break;
        }
        failures++;
        console.error("连接暂时失败，保留设备身份，稍后重试。");
      }
      const wait = Math.min(30000, 5000 * 2 ** Math.min(failures, 3));
      await new Promise((r) => {
        const timer = setTimeout(r, wait);
        const stop = () => {
          clearTimeout(timer);
          r();
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        setTimeout(() => {
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
        }, wait).unref();
      });
    }
  } finally {
    await backupReceiverWorker.stop();
    maintenance.stop();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const command = process.argv[2] || "start";
  Promise.resolve()
    .then(() =>
      (
        ({
          pair,
          workspace,
          provider,
          policy,
          admit,
          verification,
          backup: backupReceiver,
          start: run,
        })[command] ||
        (() => {
          throw new Error("未知执行端命令");
        })
      )(),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
