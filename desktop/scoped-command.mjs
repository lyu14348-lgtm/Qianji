import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdtemp, rm, realpath, stat } from "node:fs/promises";
import { join, isAbsolute, delimiter, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const execute = promisify(execFile);
export async function resolveCommand(program, env = process.env) {
  if (
    typeof program !== "string" ||
    program.length > 1024 ||
    /[\x00-\x1f]/.test(program)
  )
    throw Error("COMMAND_INVALID");
  const candidates = isAbsolute(program)
    ? [program]
    : (env.PATH || "")
        .split(delimiter)
        .filter(Boolean)
        .map((dir) =>
          join(dir, program.endsWith(".exe") ? program : program + ".exe"),
        );
  for (const candidate of candidates)
    try {
      const path = await realpath(candidate);
      if (path.toLowerCase().endsWith(".exe") && (await stat(path)).isFile())
        return path;
    } catch {}
  throw Error("EXECUTABLE_NOT_FOUND");
}
export async function runApprovedCommand({
  program,
  args,
  cwd,
  dataDir,
  signal,
  timeout = 30000,
  env = process.env,
  mcp,
}) {
  if (process.platform !== "win32") throw Error("COMMAND_HOST_UNSUPPORTED");
  if (
    !Array.isArray(args) ||
    args.length > 100 ||
    args.some(
      (x) => typeof x !== "string" || x.length > 16000 || x.includes("\0"),
    )
  )
    throw Error("COMMAND_INVALID");
  const dir = await mkdtemp(join(dataDir, "command-"));
  const allowed = new Set([
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "HOME",
  ]);
  const environment = Object.fromEntries(
    Object.entries(env).filter(([k]) => allowed.has(k.toUpperCase())),
  );
  const spec = join(dir, "spec.json");
  await writeFile(
    spec,
    JSON.stringify({
      program,
      args,
      cwd,
      environment,
      timeout: Math.min(60000, Math.max(1000, timeout)),
      mcp: mcp || null,
    }),
    { mode: 0o600 },
  );
  const source = fileURLToPath(new URL("./command-host.ps1", import.meta.url));
  const literal = (s) => "'" + s.replaceAll("'", "''") + "'";
  const script = `& ([ScriptBlock]::Create([IO.File]::ReadAllText(${literal(source)}))) -Spec ${literal(spec)}`;
  const command = join(
    env.SystemRoot || env.SYSTEMROOT || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  let child;
  try {
    const pending = execute(
      command,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      {
        cwd,
        env: environment,
        shell: false,
        windowsHide: true,
        signal,
        timeout: 75000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    child = pending.child;
    const result = await pending;
    return JSON.parse(result.stdout.replace(/^\uFEFF/, "").trim());
  } catch (e) {
    if (child && child.exitCode === null && child.signalCode === null)
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(
      () => {},
    );
  }
}
