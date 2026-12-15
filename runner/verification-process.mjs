import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
export function verificationEnvironment(
  { scratch, runtimes = [] },
  source = process.env,
) {
  const system = source.SystemRoot || source.SYSTEMROOT || "C:\\Windows";
  return {
    SYSTEMROOT: system,
    WINDIR: system,
    PATH: [...new Set(runtimes.map(dirname)), join(system, "System32")].join(
      process.platform === "win32" ? ";" : ":",
    ),
    HOME: scratch,
    USERPROFILE: scratch,
    APPDATA: scratch,
    LOCALAPPDATA: scratch,
    TEMP: scratch,
    TMP: scratch,
    TMPDIR: scratch,
    LANG: "C.UTF-8",
  };
}
/** Fixed local argv only. Output is bounded and hashed, never interpreted as a verdict. */
export function runVerificationProcess(
  {
    command,
    args,
    cwd,
    env,
    signal,
    timeoutMs = 120000,
    maxOutputBytes = 131072,
  },
  { spawnProcess = spawn } = {},
) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({
        status: "aborted",
        exitCode: null,
        closed: true,
        stdout: "",
        stderr: "",
        outputBytes: 0,
      });
      return;
    }
    let child,
      settled = false,
      timedOut = false,
      aborted = false,
      overflow = false,
      timer,
      killTimer,
      count = 0;
    const out = [],
      err = [],
      outHash = createHash("sha256"),
      errHash = createHash("sha256");
    const finish = (exitCode, closed, status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      resolve({
        status:
          status ||
          (timedOut || aborted || overflow
            ? "unknown"
            : exitCode === 0
              ? "passed"
              : "failed"),
        exitCode: Number.isInteger(exitCode) ? exitCode : null,
        closed,
        timedOut,
        aborted,
        overflow,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        stdoutHash: outHash.digest("hex"),
        stderrHash: errHash.digest("hex"),
        outputBytes: count,
      });
    };
    const stop = () => {
      if (!child || settled) return;
      try {
        child.kill();
      } catch {}
      killTimer ??= setTimeout(() => finish(null, false, "unknown"), 2000);
    };
    const abort = () => {
      aborted = true;
      stop();
    };
    const consume = (buffer, parts, hash) => {
      if (settled) return;
      buffer = Buffer.from(buffer);
      count += buffer.length;
      hash.update(buffer);
      if (count <= maxOutputBytes) parts.push(buffer);
      else {
        overflow = true;
        stop();
      }
    };
    try {
      child = spawnProcess(command, args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish(null, true, "unavailable");
      return;
    }
    child.stdout.on("data", (chunk) => consume(chunk, out, outHash));
    child.stderr.on("data", (chunk) => consume(chunk, err, errHash));
    child.once("error", () => finish(null, true, "unavailable"));
    child.once("close", (code, signalName) =>
      finish(code, true, signalName ? "unknown" : null),
    );
    timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
