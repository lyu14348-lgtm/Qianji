import { open } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileHash } from "../runner/scoped-files.mjs";
import { secureField } from "./secure-field.mjs";

// Keep transport-only material out of the model conversation and its history.
export function createHandoff({
  job,
  access,
  credentials,
  request,
  signal,
  validate,
  fs,
  exclusive,
  field = secureField,
  pollMs = 1200,
}) {
  async function post(path, body) {
    if (signal.aborted) throw Error("PERMISSION_REVOKED");
    try {
      return await request(path, "POST", { ...credentials, ...body });
    } catch (e) {
      if (/AUTHORITY_CHANGED_(410|404)/.test(e.message))
        throw Error("APPROVAL_EXPIRED");
      throw e;
    }
  }
  async function ask(kind, prompt, extra = {}) {
    await validate();
    const item = await post("/computer/runs/" + job.id + "/interactions", {
      kind,
      prompt,
      ...extra,
    });
    const path = "/computer/interactions/" + item.id;
    // The coordinator owns expiry; the phone and the PC clocks may differ.
    const timeout = Date.now() + 610000;
    while (Date.now() < timeout) {
      await sleep(pollMs, undefined, { signal });
      const started = Date.now();
      const result = await post(path + "/poll", {});
      if (result.state === "pending") continue;
      if (
        result.state !== "answered" ||
        !["submit", "manual"].includes(result.decision)
      )
        throw Error("APPROVAL_DENIED");
      await validate();
      const deadline = Number.isSafeInteger(result.remainingMs)
        ? started + Math.min(30000, result.remainingMs)
        : 0;
      return { ...result, path, deadline };
    }
    throw Error("APPROVAL_EXPIRED");
  }
  return async function handoff(action) {
    await validate();
    if (action.action === "send_file") {
      if (!access.rights.read) throw Error("OPERATION_NOT_GRANTED");
      const path = await fs.path(action.path),
        file = await open(path, "r");
      let content;
      try {
        const st = await file.stat();
        if (
          !st.isFile() ||
          st.nlink !== 1 ||
          !st.size ||
          st.size > 10 * 1024 * 1024
        )
          throw Error("FILE_NOT_READABLE");
        content = Buffer.alloc(st.size);
        let total = 0;
        while (total < st.size) {
          const { bytesRead } = await file.read(
            content,
            total,
            st.size - total,
            total,
          );
          if (!bytesRead) throw Error("FILE_CHANGED");
          total += bytesRead;
        }
        const after = await file.stat();
        if (
          after.size !== st.size ||
          after.mtimeMs !== st.mtimeMs ||
          after.nlink !== 1
        )
          throw Error("FILE_CHANGED");
      } finally {
        await file.close();
      }
      const payload = {
        name: basename(path),
        size: content.length,
        hash: fileHash(content),
      };
      const response = await ask("file", "确认交付文件", { file: payload });
      try {
        const receipt = await post(response.path + "/deliver", {
          content: content.toString("base64"),
        });
        if (!receipt.ok || receipt.sha256 !== payload.hash)
          throw Error("MCP_OUTCOME_UNKNOWN");
        return {
          ok: true,
          delivered: true,
          name: payload.name,
          size: payload.size,
        };
      } catch (e) {
        if (/AUTHORITY_CHANGED_(403|409)/.test(e.message)) throw e;
        throw Error("MCP_OUTCOME_UNKNOWN");
      }
    }
    if (
      action.action !== "ask_user" ||
      typeof action.body !== "string" ||
      !action.body.trim() ||
      action.body.length > 500
    )
      throw Error("ACTION_INVALID");
    const { tool: kind, body: prompt } = action;
    if (kind === "question" || kind === "confirm") {
      if (
        kind === "question" &&
        /验证码|密码|手机号|口令|短信码|登录码|otp\b|authenticator|verification code|pass(word|code)|token|phone number/i.test(
          prompt,
        )
      )
        throw Error("SENSITIVE_INPUT_BLOCKED");
      const answer = await ask(kind, prompt);
      return kind === "question"
        ? { ok: true, answer: answer.value }
        : { ok: true, confirmed: true };
    }
    if (
      !["phone", "code", "qr"].includes(kind) ||
      !access.rights.mcp ||
      access.ownerId !== job.requesterId
    )
      throw Error("OPERATION_NOT_GRANTED");
    let target;
    try {
      target = JSON.parse(action.input);
    } catch {
      throw Error("ACTION_INVALID");
    }
    if (
      !target ||
      !/^[1-9][0-9]{0,18}$/.test(String(target.handle)) ||
      typeof target.elementId !== "string" ||
      !/^[-0-9.]{1,240}$/.test(target.elementId)
    )
      throw Error("ACTION_INVALID");
    const ref = {
      handle: String(target.handle),
      elementId: target.elementId,
      kind,
    };
    const label =
      kind === "phone"
        ? "手机号输入框"
        : kind === "code"
          ? "验证码输入框"
          : "登录二维码";
    await ask(
      "confirm",
      "核对电脑上的" +
        label +
        "？" +
        (kind === "qr"
          ? "仅截取这个二维码供本人查看。"
          : "只核对网页和控件，不会填写内容。"),
      { target: "窗口 " + ref.handle + " · 控件 " + ref.elementId },
    );
    const inspect = await exclusive(async () => {
      await validate();
      return field({ ...ref, mode: "prepare" }, signal);
    });
    if (
      !inspect?.target ||
      !inspect?.stamp ||
      (kind === "qr" && !inspect.image)
    ) {
      await ask(
        "confirm",
        "无法安全识别指定控件。请本人在电脑上完成验证后确认，或取消本次任务。",
      );
      return { ok: true, manual: true, verify: true };
    }
    const reply = await ask(kind, prompt, {
      target: inspect.target,
      ...(kind === "qr" ? { image: inspect.image } : {}),
    });
    if (kind === "qr" || reply.decision === "manual")
      return { ok: true, manual: true, verify: true };
    const value = reply.value;
    if (!(kind === "phone" ? /^\+?[0-9]{6,16}$/ : /^[0-9]{4,10}$/).test(value))
      throw Error("ACTION_INVALID");
    await exclusive(async () => {
      await validate();
      if (Date.now() >= reply.deadline) throw Error("APPROVAL_EXPIRED");
      const outcome = await field(
        {
          ...ref,
          mode: "fill",
          stamp: inspect.stamp,
          value,
          deadline: reply.deadline,
        },
        signal,
      );
      if (!outcome?.filled) throw Error("MCP_TOOL_FAILED");
    });
    return { ok: true, filled: true, verify: true };
  };
}
