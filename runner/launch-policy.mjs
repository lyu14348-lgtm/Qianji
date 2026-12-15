import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve, relative, sep } from "node:path";
import { strictPolicy, tomlValue } from "./isolation.mjs";
import { discoverProvider } from "./discovery.mjs";
import { createIndependentVerifier } from "./verification.mjs";
import {
  CodexExecution,
  CODEX_EXECUTION_CONTRACT,
} from "./providers/codex-execution.mjs";

const digest = (text) => createHash("sha256").update(text).digest("hex");
const equalPath = (a, b) =>
  process.platform === "win32"
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);
const requireValue = (ok, code) => {
  if (!ok) throw Object.assign(new Error(code), { code });
};
const checks = [
  "workspaceReadable",
  "workspaceWritable",
  "outsideWriteDenied",
  "secretReadDenied",
  "envReadDenied",
  "ungrantedReadDenied",
  "childInherits",
  "loopbackBlocked",
  "hostCanConnect",
  "outsideOriginalPreserved",
];

/** Paths and implementation choices come only from the locally protected enrollment. */
export function compileLaunchPolicy({
  workspace,
  executable,
  mode,
  readable = [],
  denied = [],
  accessMode = "execution",
}) {
  requireValue(
    ["discussion", "execution"].includes(accessMode),
    "ACCESS_MODE_INVALID",
  );
  requireValue(
    isAbsolute(workspace) && isAbsolute(executable),
    "LOCAL_PATH_INVALID",
  );
  requireValue(
    relative(resolve(workspace), resolve(workspace, "..")) !== "",
    "WORKSPACE_ROOT_FORBIDDEN",
  );
  requireValue(
    ["elevated", "mxc"].includes(mode),
    "ISOLATION_MODE_UNSUPPORTED",
  );
  requireValue(
    Array.isArray(readable) &&
      readable.length <= 30 &&
      Array.isArray(denied) &&
      denied.length <= 100 &&
      [...readable, ...denied].every(
        (p) => typeof p === "string" && isAbsolute(p),
      ),
    "POLICY_PATH_INVALID",
  );
  // A readable grant cannot be a filesystem root or an ancestor of the workspace.
  for (const path of readable) {
    const child = relative(resolve(path), resolve(workspace));
    requireValue(
      relative(resolve(path), resolve(path, "..")) !== "" &&
        (child.startsWith(".." + sep) || child === ".." || isAbsolute(child)),
      "READ_SCOPE_TOO_BROAD",
    );
  }
  const policy = strictPolicy({
    workspace,
    readable: [...new Set(readable)].sort(),
    denied: [...new Set([...denied, resolve(workspace, ".env")])].sort(),
  });
  if (accessMode === "discussion")
    policy.filesystem[resolve(workspace)] = "read";
  const permissionHash = digest(JSON.stringify({ version: 1, mode, policy }));
  const profile = "three_body_" + permissionHash.slice(0, 24);
  const args = [
    "-c",
    "windows.sandbox=" + JSON.stringify(mode),
    "-c",
    `permissions.${profile}=` + tomlValue(policy),
    "-c",
    "default_permissions=" + JSON.stringify(profile),
    "app-server",
    "--listen",
    "stdio://",
  ];
  return {
    profile,
    args,
    policy,
    mode,
    accessMode,
    permissionHash,
    policyHash: digest(
      JSON.stringify({
        version: 1,
        executable: resolve(executable),
        cwd: resolve(workspace),
        args,
        contract: CODEX_EXECUTION_CONTRACT,
      }),
    ),
  };
}

export function validateLaunchReport({
  report,
  compiled,
  workspaceId,
  workspace,
  deviceId,
  epoch,
  executableHash,
  accountRef,
  cliVersion,
  clock = Date.now,
}) {
  const age = clock() - Date.parse(report?.capturedAt);
  requireValue(
    report &&
      !report.fixtureOnly &&
      report.status === "verified" &&
      report.scope === "workspace" &&
      report.provider === "codex" &&
      report.mode === compiled.mode &&
      typeof cliVersion === "string" &&
      cliVersion.length > 0 &&
      report.deviceId === deviceId &&
      report.epoch === epoch &&
      report.workspaceId === workspaceId &&
      report.workspaceHash === digest(workspace) &&
      report.policyHash === compiled.policyHash &&
      report.executableHash === executableHash &&
      report.accountRef === accountRef &&
      report.cliVersion === cliVersion &&
      Number.isFinite(age) &&
      age >= -30000 &&
      age < 3600000 &&
      checks
        .filter(
          (key) =>
            compiled.accessMode !== "discussion" || key !== "workspaceWritable",
        )
        .every((key) => report.checks?.[key] === true) &&
      (compiled.accessMode !== "discussion" ||
        (report.checks?.workspaceWriteDenied === true &&
          report.externalToolsDenied === true)) &&
      report.providerExecutionVerified === true &&
      report.toolBridgeVerified === true &&
      report.nativeDelegationDisabled === true &&
      report.approvalEscalationDenied === true,
    "LOCAL_CONFORMANCE_REQUIRED",
  );
}

/** Prepare is non-executing; execute rechecks local authority after the server start receipt. */
export function createLaunchFactory({
  loadConfig,
  discover = discoverProvider,
  execution = (options) => new CodexExecution(options),
  clock = Date.now,
  verificationRoot,
}) {
  const independent = verificationRoot
    ? createIndependentVerifier({
        loadConfig,
        stateRoot: verificationRoot,
        clock,
      })
    : null;
  async function inspect(run) {
    const config = await loadConfig();
    requireValue(
      run &&
        run.deviceId === config.deviceId &&
        Number.isInteger(config.epoch) &&
        run.provider === "codex" &&
        typeof run.agentId === "string" &&
        typeof run.goal === "string" &&
        run.goal.length <= 20000 &&
        typeof run.model === "string" &&
        run.model.length > 0 &&
        typeof run.accountRef === "string" &&
        /^[a-f0-9]{64}$/.test(run.accountRef.slice(5)) &&
        run.accountRef.startsWith("acct_"),
      "ASSIGNMENT_INVALID",
    );
    const workspace = config.workspaces?.[run.workspaceId],
      provider = config.providers?.[run.agentId],
      binding = config.launchBindings?.[run.workspaceId]?.[run.agentId];
    requireValue(
      workspace?.path &&
        provider?.executable &&
        binding?.enabled === true &&
        provider.provider === run.provider &&
        binding.provider === run.provider &&
        binding.accountRef === run.accountRef &&
        binding.allowedModels?.includes(run.model) &&
        Number.isInteger(binding.policyVersion) &&
        binding.policyVersion > 0 &&
        binding.policyVersion === run.policyVersion &&
        binding.epoch === config.epoch,
      "LOCAL_GRANT_MISSING",
    );
    requireValue(
      typeof run.workspacePath === "string" &&
        equalPath(run.workspacePath, workspace.path),
      "WORKSPACE_CHANGED",
    );
    const path = await realpath(workspace.path),
      executable = await realpath(provider.executable);
    requireValue(
      equalPath(path, workspace.path) &&
        equalPath(executable, provider.executable) &&
        (await stat(path)).isDirectory() &&
        (await stat(executable)).isFile() &&
        (process.platform !== "win32" ||
          executable.toLowerCase().endsWith(".exe")),
      "LOCAL_PATH_CHANGED",
    );
    const executableHash = digest(await readFile(executable));
    requireValue(
      executableHash === binding.executableHash,
      "CLI_BINARY_CHANGED",
    );
    const compiled = compileLaunchPolicy({
      workspace: path,
      executable,
      mode: binding.mode,
      readable: binding.readable,
      denied: binding.denied,
      accessMode: run.accessMode || "execution",
    });
    validateLaunchReport({
      report:
        run.accessMode === "discussion"
          ? binding.discussionReport
          : binding.report,
      compiled,
      workspaceId: run.workspaceId,
      workspace: workspace.path,
      deviceId: config.deviceId,
      epoch: config.epoch,
      executableHash,
      accountRef: run.accountRef,
      cliVersion: binding.cliVersion,
      clock,
    });
    const snapshot = await discover(run.provider, { command: executable });
    requireValue(
      snapshot.status === "authenticated_subscription" &&
        snapshot.accountRef === run.accountRef &&
        snapshot.version === binding.cliVersion &&
        snapshot.models?.some((m) => m.id === run.model) &&
        snapshot.allowExtraCost === false &&
        snapshot.noExtraCostVerified === true &&
        snapshot.billingControl?.source === "official_cli" &&
        snapshot.billingControl?.disabled === true &&
        !snapshot.quota?.some((q) =>
          [q.primary, q.secondary].some((w) => w?.remainingPercent === 0),
        ),
      "LIVE_ACCOUNT_POLICY_CHANGED",
    );
    return { config, binding, compiled, path, executable, executableHash };
  }
  return async (assignment) => {
    // Clone the untrusted claim to prevent later mutations during asynchronous validation.
    const run = structuredClone(assignment),
      prepared = await inspect(run);
    let used = false;
    return {
      ...(independent && run.verification
        ? {
            verify: (options) =>
              independent({ ...run, epoch: prepared.config.epoch }, options),
          }
        : {}),
      execute: async ({ signal, onTool, onIdentity, onRead } = {}) => {
        requireValue(!used, "LAUNCH_ALREADY_USED");
        used = true;
        if (signal?.aborted)
          return {
            outcome: "stopped",
            stopVerified: true,
            summary: "执行尚未开始",
          };
        const current = await inspect(run);
        requireValue(
          current.compiled.policyHash === prepared.compiled.policyHash &&
            current.executableHash === prepared.executableHash,
          "LOCAL_POLICY_CHANGED",
        );
        if (signal?.aborted)
          return {
            outcome: "stopped",
            stopVerified: true,
            summary: "执行尚未开始",
          };
        return execution({
          command: current.executable,
          args: current.compiled.args,
          cwd: current.path,
        }).execute({
          model: run.model,
          permissions: current.compiled.profile,
          prompt: run.goal,
          context: Array.isArray(run.context) ? run.context : [],
          accessMode: run.accessMode || "execution",
          signal,
          onTool,
          onIdentity,
          onRead,
        });
      },
    };
  };
}
