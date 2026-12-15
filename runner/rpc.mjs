import { providerLaunch } from "./provider-launch.mjs";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

export class RpcFailure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** A bounded NDJSON RPC connection. Provider output never grants process permission. */
export class StdioRpc extends EventEmitter {
  constructor(
    command,
    args,
    { cwd, env, timeoutMs = 15000, maxFrameBytes = 4 * 1024 * 1024 } = {},
  ) {
    super();
    this.pending = new Map();
    this.sequence = 0;
    this.buffer = "";
    this.timeoutMs = timeoutMs;
    this.maxFrameBytes = maxFrameBytes;
    this.closed = false;
    const launch = providerLaunch(command, args);
    this.process = spawn(launch.command, launch.args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    this.process.stdout.setEncoding("utf8");
    this.process.stdout.on("data", (chunk) => this.consume(chunk));
    // Discard raw stderr: vendor auth diagnostics can contain sensitive material.
    this.process.stderr.resume();
    this.process.on("error", () =>
      this.fail(new RpcFailure("SPAWN_FAILED", "无法启动已登记的CLI程序")),
    );
    this.process.on("exit", (code) =>
      this.fail(
        new RpcFailure(
          "PROCESS_EXITED",
          `CLI连接已关闭（${code ?? "signal"}）`,
        ),
      ),
    );
    this.process.stdin.on("error", () =>
      this.fail(new RpcFailure("PIPE_CLOSED", "CLI输入连接已关闭")),
    );
  }
  consume(chunk) {
    this.buffer += chunk;
    if (
      Buffer.byteLength(this.buffer) > this.maxFrameBytes &&
      !this.buffer.includes("\n")
    )
      return this.terminate("FRAME_TOO_LARGE");
    let end;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      if (Buffer.byteLength(line) > this.maxFrameBytes)
        return this.terminate("FRAME_TOO_LARGE");
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        return this.terminate("PROTOCOL_INVALID");
      }
      if (!frame || typeof frame !== "object" || Array.isArray(frame))
        return this.terminate("PROTOCOL_INVALID");
      if (frame.id !== undefined && frame.method) {
        this.emit("request", frame);
        continue;
      }
      if (frame.id !== undefined) {
        const entry = this.pending.get(String(frame.id));
        if (!entry) continue;
        clearTimeout(entry.timer);
        this.pending.delete(String(frame.id));
        if (frame.error)
          entry.reject(
            new RpcFailure(
              "RPC_" + (frame.error.code ?? "ERROR"),
              "CLI拒绝了此协议请求",
            ),
          );
        else entry.resolve(frame.result);
      } else if (typeof frame.method === "string")
        this.emit("notification", frame);
    }
    if (Buffer.byteLength(this.buffer) > this.maxFrameBytes)
      this.terminate("FRAME_TOO_LARGE");
  }
  send(frame) {
    if (this.closed) throw new RpcFailure("CONNECTION_CLOSED", "CLI连接已关闭");
    this.process.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n",
    );
  }
  request(method, params = {}, timeoutMs = this.timeoutMs) {
    if (this.closed)
      return Promise.reject(
        new RpcFailure("CONNECTION_CLOSED", "CLI连接已关闭"),
      );
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        reject(new RpcFailure("REQUEST_TIMEOUT", "CLI请求超时，状态未确认"));
      }, timeoutMs);
      this.pending.set(String(id), { resolve, reject, timer });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(String(id));
        reject(e);
      }
    });
  }
  notify(method, params = {}) {
    this.send({ method, params });
  }
  respond(id, result) {
    this.send({ id, result });
  }
  rejectRequest(id, code = -32601, message = "此宿主尚未支持该请求") {
    this.send({ id, error: { code, message } });
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    this.emit("closed", { code: error.code });
  }
  terminate(code) {
    this.fail(new RpcFailure(code, "CLI协议数据无效"));
    this.process.kill();
  }
  async close() {
    if (this.process.exitCode !== null) return;
    this.fail(new RpcFailure("CONNECTION_CLOSED", "连接已结束"));
    this.process.stdin.end();
    await Promise.race([
      new Promise((resolve) => this.process.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 700)),
    ]);
    if (this.process.exitCode === null) this.process.kill();
  }
}
