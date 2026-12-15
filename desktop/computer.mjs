import { readFile, writeFile, mkdir, realpath, lstat } from "node:fs/promises";
import { join, parse } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createScopedFiles } from "../runner/scoped-files.mjs";
import { computerLoop } from "../runner/computer-loop.mjs";
import { accessReply } from "../runner/access-status.mjs";
import { resolveCommand, runApprovedCommand } from "./scoped-command.mjs";
import { fileURLToPath } from "node:url";
// Only stable categories cross IPC. Native exception text can include local
// paths, command lines and private tool data. A lost receipt is never retried.
export function computerFailure(error, phase) {
  const code = String(error?.message || "");
  if (phase === "receipt" || code === "MCP_OUTCOME_UNKNOWN")
    return "operation_uncertain";
  if (
    [
      "access_check_failed",
      "service_rejected",
      "permission_revoked",
      "permission_denied",
      "login_required",
    ].includes(code)
  )
    return code;
  if (/^(LOGIN_REQUIRED|AUTHORITY_CHANGED_401)$/.test(code))
    return "login_required";
  if (/^(PERMISSION_REVOKED|AUTHORITY_CHANGED_409)$/.test(code))
    return "permission_revoked";
  if (code === "AUTHORITY_CHANGED_403") return "service_rejected";
  if (code === "OPERATION_NOT_GRANTED") return "tool_not_granted";
  if (code === "SENSITIVE_INPUT_BLOCKED") return "sensitive_input_blocked";
  if (code === "VAULT_UNAVAILABLE") return "vault_unavailable";
  if (code === "PRIVATE_WINDOW_OPEN") return "private_window_open";
  if (/^(PATH_FORBIDDEN|PATH_OUTSIDE_WORKSPACE|LINK_FORBIDDEN)$/.test(code))
    return "workspace_boundary";
  if (phase === "access") return "access_check_failed";
  if (phase === "dispatched" && code !== "MCP_TOOL_FAILED")
    return "operation_uncertain";
  if (phase === "workspace") return "workspace_unavailable";
  if (code === "APPROVAL_EXPIRED") return "approval_expired";
  if (code === "APPROVAL_DENIED") return "approval_denied";
  if (code === "STEP_LIMIT") return "step_limit";
  if (code === "EXECUTABLE_NOT_FOUND") return "program_unavailable";
  if (code === "MCP_TOOL_FAILED") return "software_failed";
  if (
    /^(ACTION_INVALID|ACTION_UNSUPPORTED|COMMAND_INVALID|MCP_INPUT_INVALID|MCP_TOOL_INVALID|WRITE_INVALID|READ_RANGE_INVALID)$/.test(
      code,
    )
  )
    return "action_format_invalid";
  if (
    /^(FILE_CHANGED|BINARY_FILE_UNSUPPORTED|FILE_NOT_READABLE|COMMAND_CWD_INVALID)$/.test(
      code,
    ) ||
    (["preparation", "operation"].includes(phase) &&
      ["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM"].includes(error?.code))
  )
    return "file_unavailable";
  if (
    /^(AUTHORITY_CHANGED_5\d\d|AUTHORITY_CHANGED_429|fetch failed)$/.test(
      code,
    ) ||
    error?.name === "TimeoutError"
  )
    return "access_check_failed";
  return "execution_failed";
}
// Give planners a stable alias. Only this client resolves it, and the owner
// still approves the real executable, exact arguments and MCP request.
const WINDOWS_BROKER = "three-body:windows";
function windowsMcpLaunch() {
  return {
    program: join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `& ([ScriptBlock]::Create([IO.File]::ReadAllText('${fileURLToPath(new URL("./windows-mcp.ps1", import.meta.url)).replaceAll("'", "''")}')))`,
    ],
  };
}
const digest = (x) =>
  createHash("sha256")
    .update(typeof x === "string" || Buffer.isBuffer(x) ? x : JSON.stringify(x))
    .digest("hex");
export function createDesktopComputer({
  dataDir,
  installationId,
  origin,
  request,
  chooseDirectory,
  confirmDirectory,
  prepareLogin,
  privateWindowOpen = () => false,
  commandRunner = runApprovedCommand,
  clock = Date.now,
}) {
  const file = join(dataDir, "computer-directories.json"),
    active = new Set();
  let saving = Promise.resolve();
  // Conversation/model turns may overlap. Actual command/MCP effects on this
  // physical computer must not fight over the foreground or input devices.
  let executionTail = Promise.resolve(),
    pending = 0,
    generation = 0;
  const exclusive = (fn) => {
    const current = generation;
    pending++;
    const next = executionTail
      .then(() => {
        if (current !== generation) throw Error("PERMISSION_REVOKED");
        if (privateWindowOpen()) throw Error("PRIVATE_WINDOW_OPEN");
        return fn();
      })
      .finally(() => {
        pending--;
      });
    executionTail = next.catch(() => {});
    return next;
  };
  async function load() {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      return { version: 1, items: [] };
    }
  }
  async function store(value) {
    saving = saving.then(async () => {
      await mkdir(dataDir, { recursive: true });
      await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    });
    return saving;
  }
  async function pick(channelId) {
    const state = await request("/state");
    if (!state.channels.some((c) => c.id === channelId))
      throw Error("PROJECT_UNAVAILABLE");
    const selected = await chooseDirectory();
    if (!selected) return null;
    const path = await realpath(selected),
      stat = await lstat(path, { bigint: true }),
      home = process.env.USERPROFILE || process.env.HOME;
    if (
      !stat.isDirectory() ||
      path.toLowerCase() === parse(path).root.toLowerCase() ||
      path.toLowerCase() === home?.toLowerCase() ||
      /^\\\\/.test(path) ||
      /(?:^|[\\/])(?:Windows|\.codex|\.aws|\.ssh)(?:[\\/]|$)/i.test(path)
    )
      throw Error("CHOOSE_PROJECT_FOLDER");
    if (!(await confirmDirectory(path))) return null;
    const config = await load();
    let item = config.items.find(
      (i) =>
        i.origin === origin &&
        i.ownerId === state.me.id &&
        i.channelId === channelId &&
        i.path === path,
    );
    if (!item) {
      item = {
        localId: randomUUID(),
        origin,
        ownerId: state.me.id,
        channelId,
        path,
        identity: { dev: String(stat.dev), ino: String(stat.ino) },
      };
      config.items.push(item);
      await store(config);
    }
    return {
      installationId,
      localId: item.localId,
      path,
      name: parse(path).base || "项目目录",
      channelId,
    };
  }
  async function execute(
    job,
    complete,
    communicate,
    { question, nativeTools = false } = {},
  ) {
    const controller = new AbortController();
    active.add(controller);
    let stopped = false,
      lastAccess,
      consumed = false,
      stoppedReason,
      phase = "access";
    const credentials = { installationId, leaseId: job.leaseId };
    const validate = async () => {
      if (stopped || controller.signal.aborted)
        throw Error(stoppedReason || "PERMISSION_REVOKED");
      let value;
      try {
        value = await request(`/computer/runs/${job.id}`, "POST", credentials);
      } catch (error) {
        throw Error(computerFailure(error, "access"));
      }
      if (controller.signal.aborted || stopped)
        throw Error(stoppedReason || "permission_revoked");
      if (
        value.localId !== job.computerAccess.localId ||
        value.grantId !== job.computerAccess.grantId ||
        value.ownerId !== job.computerAccess.ownerId ||
        value.channelId !== job.computerAccess.channelId ||
        value.version !== job.computerAccess.version
      )
        throw Error("PERMISSION_REVOKED");
      lastAccess = value;
      return value;
    };
    let poll;
    try {
      const access = await validate();
      phase = "workspace";
      const config = await load();
      const local = config.items.find(
        (i) =>
          i.localId === access.localId &&
          i.ownerId === access.ownerId &&
          i.channelId === access.channelId &&
          i.origin === origin,
      );
      if (!local) throw Error("WORKSPACE_NOT_REGISTERED_ON_THIS_PC");
      const fs = await createScopedFiles({
        root: local.path,
        identity: local.identity,
        recoveryDir: join(dataDir, "file-recovery", local.localId),
      });
      if (question) return accessReply(question, access);
      phase = "planning";
      // Only a matching, server-verified request from this PC's owner can
      // enable a single-use local action. No model-specified URL or account.
      let login;
      if (
        prepareLogin &&
        access.rights.mcp &&
        job.requesterId === access.ownerId &&
        !access.handoff &&
        !job.discussionDepth &&
        job.session?.group === false &&
        /登录|登陆|登入|填入|填充|sign in|log in|fill/iu.test(
          job.context?.find((m) => m.id === job.sourceMessageId)?.body || "",
        )
      ) {
        login = await prepareLogin(job).catch(() => ({ blocked: true }));
        if (login?.blocked) throw Error("VAULT_UNAVAILABLE");
      }
      let checking = false;
      poll = setInterval(() => {
        if (checking) return;
        checking = true;
        validate()
          .catch((error) => {
            stoppedReason = computerFailure(error, "access");
            stopped = true;
            controller.abort();
          })
          .finally(() => (checking = false));
      }, 2500);
      poll.unref?.();
      const operate = async (action) => {
        await validate();
        phase = "preparation";
        const kind =
          action.action === "write_file"
            ? "write"
            : action.action.startsWith("mcp_")
              ? "mcp"
              : action.action === "run_command"
                ? "execute"
                : "read";
        if (lastAccess.rights[kind] !== true)
          throw Error("OPERATION_NOT_GRANTED");
        if ((kind === "execute" || kind === "mcp") && privateWindowOpen())
          throw Error("PRIVATE_WINDOW_OPEN");
        if (kind === "mcp" && action.program === WINDOWS_BROKER) {
          if (
            action.args != null &&
            (!Array.isArray(action.args) || action.args.length)
          )
            throw Error("COMMAND_INVALID");
          action = { ...action, ...windowsMcpLaunch() };
        }
        let prepared, summary;
        const localFill = action.program === "three-body:vault";
        if (localFill) {
          if (
            !login ||
            action.action !== "mcp_call_tool" ||
            action.tool !== "fill_login" ||
            !Array.isArray(action.args) ||
            action.args.length ||
            (action.cwd || ".") !== "." ||
            !/^\s*\{\s*\}\s*$/.test(action.input || "{}")
          )
            throw Error("OPERATION_NOT_GRANTED");
          summary = {
            program: "three-body:vault",
            args: [],
            cwd: ".",
            mcp: {
              method: "tools/call",
              params: { name: "fill_login", arguments: {} },
            },
          };
          prepared = { ...summary, revision: login.revision };
        } else if (kind === "execute" || kind === "mcp") {
          if (
            !Array.isArray(action.args) ||
            action.args.length > 100 ||
            action.args.some(
              (x) =>
                typeof x !== "string" || x.length > 16000 || x.includes("\0"),
            )
          )
            throw Error("COMMAND_INVALID");
          const program = await resolveCommand(action.program),
            cwd = await fs.path(action.cwd || ".");
          if (!(await lstat(cwd)).isDirectory())
            throw Error("COMMAND_CWD_INVALID");
          prepared = {
            program,
            args: action.args,
            cwd,
            executableHash: digest(await readFile(program)),
          };
          summary = { program, args: action.args, cwd };
          if (kind === "mcp") {
            if (
              action.action === "mcp_call_tool" &&
              (typeof action.tool !== "string" || action.tool.length > 200)
            )
              throw Error("MCP_TOOL_INVALID");
            let input = {};
            if (action.action === "mcp_call_tool") {
              try {
                input = JSON.parse(action.input || "{}");
              } catch {
                throw Error("MCP_INPUT_INVALID");
              }
              if (
                !input ||
                Array.isArray(input) ||
                typeof input !== "object" ||
                JSON.stringify(input).length > 8000
              )
                throw Error("MCP_INPUT_INVALID");
            }
            prepared.mcp = {
              method:
                action.action === "mcp_list_tools"
                  ? "tools/list"
                  : "tools/call",
              ...(action.action === "mcp_call_tool"
                ? { params: { name: action.tool, arguments: input } }
                : { params: {} }),
            };
            summary = { ...summary, mcp: prepared.mcp };
          }
        } else {
          await fs.path(action.path || ".", { missing: kind === "write" });
          summary = {
            action: action.action,
            path: action.path || ".",
            ...(kind === "write"
              ? { bytes: Buffer.byteLength(String(action.content || "")) }
              : {}),
          };
          prepared = action;
        }
        const hash = digest({
          grantId: lastAccess.grantId,
          version: lastAccess.version,
          action: prepared,
        });
        phase = "approval";
        const operation = await request(
          `/computer/runs/${job.id}/operations`,
          "POST",
          { ...credentials, kind, summary, digest: hash },
        );
        if (kind === "execute" || kind === "mcp") {
          const until = clock() + 600000;
          while (clock() < until) {
            if (controller.signal.aborted) throw Error("PERMISSION_REVOKED");
            const status = await request(
              `/computer/operations/${operation.id}`,
              "POST",
              credentials,
            );
            if (status.state === "approved") break;
            if (status.state === "expired") throw Error("APPROVAL_EXPIRED");
            if (status.state === "cancelled") throw Error("PERMISSION_REVOKED");
            if (status.state !== "pending") throw Error("APPROVAL_DENIED");
            await new Promise((resolve) => setTimeout(resolve, 700));
          }
          if (clock() >= until) throw Error("APPROVAL_EXPIRED");
          if (
            !localFill &&
            digest(await readFile(prepared.program)) !== prepared.executableHash
          )
            throw Error("EXECUTABLE_CHANGED");
        }
        await validate();
        await request(`/computer/operations/${operation.id}/consume`, "POST", {
          ...credentials,
          digest: hash,
        });
        let result;
        phase = "operation";
        try {
          if (localFill) {
            const ticket = login;
            login = undefined;
            result = await exclusive(async () => {
              await validate();
              if (controller.signal.aborted) throw Error("PERMISSION_REVOKED");
              phase = "dispatched";
              if (!(await ticket.run())) throw Error("MCP_TOOL_FAILED");
              return { filled: true, submitted: false };
            });
          } else if (action.action === "read_file")
            result = await fs.read(
              action.path,
              action.offset ?? 0,
              action.limit ?? 4000,
            );
          else if (action.action === "list_files")
            result = await fs.list(action.path || ".");
          else if (action.action === "write_file")
            result = await fs.write(
              action.path,
              action.content,
              action.expectedHash ?? "absent",
            );
          else
            result = await exclusive(async () => {
              await validate();
              if (controller.signal.aborted) throw Error("PERMISSION_REVOKED");
              if (
                digest(await readFile(prepared.program)) !==
                prepared.executableHash
              )
                throw Error("EXECUTABLE_CHANGED");
              phase = "dispatched";
              return commandRunner({
                ...prepared,
                dataDir,
                signal: controller.signal,
              });
            });
          if (kind === "mcp" && !localFill) {
            if (result.timedOut || result.outputLimit || result.exitCode !== 0)
              throw Error("MCP_OUTCOME_UNKNOWN");
            let parsed;
            try {
              parsed = JSON.parse(result.stdout);
            } catch {
              throw Error("MCP_OUTCOME_UNKNOWN");
            }
            if (!parsed || typeof parsed !== "object")
              throw Error("MCP_OUTCOME_UNKNOWN");
            if (parsed.isError) throw Error("MCP_TOOL_FAILED");
            result = parsed;
          }
          phase = "receipt";
          await request(
            `/computer/operations/${operation.id}/complete`,
            "POST",
            {
              ...credentials,
              ok: true,
              result:
                kind === "execute"
                  ? "命令已结束，退出码 " + result.exitCode
                  : kind === "mcp"
                    ? localFill
                      ? "账号已在本机填入，待本人提交"
                      : "软件操作已完成"
                    : "文件操作已完成",
            },
          );
          phase = "planning";
          return { ok: true, result };
        } catch (e) {
          if (phase === "receipt") throw e;
          await request(
            `/computer/operations/${operation.id}/complete`,
            "POST",
            { ...credentials, ok: false, result: computerFailure(e, phase) },
          ).catch(() => {});
          throw e;
        }
      };
      let handoff;
      const outcome = await computerLoop({
        job: {
          ...job,
          computerAccess: access,
          mcpServers:
            access.rights.mcp === true
              ? [
                  ...(login
                    ? [
                        {
                          name: "Local account vault",
                          program: "three-body:vault",
                          args: [],
                          tools: ["fill_login"],
                        },
                      ]
                    : []),
                  {
                    name: "Windows Desktop",
                    program: WINDOWS_BROKER,
                    args: [],
                    tools: [
                      "list_windows",
                      "inspect_window",
                      "open_url",
                      "launch_app",
                      "invoke_element",
                      "set_value",
                    ],
                  },
                ]
              : [],
        },
        complete: async (options) => {
          const result = await complete(options);
          consumed ||= result.read === true;
          return result;
        },
        operate,
        nativeTools,
        maxSteps: 32,
        handoff: async (action) => {
          if (!handoff) {
            const { createHandoff } = await import("./handoffs.mjs");
            handoff = createHandoff({
              job,
              access,
              credentials,
              request,
              signal: controller.signal,
              validate,
              fs,
              operate,
              commandRunner,
              dataDir,
              exclusive,
              windowsMcpLaunch,
            });
          }
          return handoff(action);
        },
        authorize: validate,
        signal: controller.signal,
        communicate: communicate && ((action) => communicate(job, action)),
      });
      if (stoppedReason || controller.signal.aborted)
        throw Error(stoppedReason || "PERMISSION_REVOKED");
      return outcome;
    } catch (e) {
      return {
        ok: false,
        body: "",
        read: consumed,
        reason:
          phase === "receipt" ||
          (phase === "dispatched" && e.message !== "MCP_TOOL_FAILED")
            ? "operation_uncertain"
            : stoppedReason ||
              (controller.signal.aborted
                ? "permission_revoked"
                : computerFailure(e, phase)),
      };
    } finally {
      stopped = true;
      clearInterval(poll);
      controller.abort();
      active.delete(controller);
    }
  }
  return {
    pick,
    // Phone gestures refer to a particular frame. Never queue a stale tap.
    tryTap: (fn) => (pending || privateWindowOpen() ? false : exclusive(fn)),
    localLogin: (fn) =>
      exclusive(fn).catch(() => ({
        code: "busy",
        items: [],
        canOpen: false,
      })),
    checkAccess: (job, question) => execute(job, null, null, { question }),
    execute,
    stop: () => {
      generation++;
      for (const controller of active) controller.abort();
    },
  };
}
