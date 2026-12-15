import { randomBytes, randomInt } from "node:crypto";
import { createDeskAccess } from "./desk-access.mjs";

// A single viewer and a single volatile frame per installation. The existing
// eight-digit desktop-initiated flow retains its own agent/workspace checks.
export function createDeskView({
  db,
  need,
  computerAccess,
  sessionHash,
  clock = Date.now,
}) {
  const streams = new Map();
  const token = () => randomBytes(32).toString("hex");
  const valid = db.prepare(
    "SELECT expires FROM sessions WHERE token=? AND user_id=? AND expires>?",
  );
  const grant = db.prepare(
    "SELECT version FROM agent_access WHERE workspace_id=? AND agent_id=? AND state='approved'",
  );
  function createStream(fields, now) {
    const { installationId } = fields;
    need(
      !streams.has(installationId) && streams.size < 48,
      "电脑正在分享，请先结束或稍后重试",
      409,
    );
    const s = {
      ...fields,
      started: now,
      seenHost: now,
      seenViewer: now,
      image: "",
      seq: 0,
      ready: false,
      shown: new Map(),
      consumed: 0,
    };
    streams.set(installationId, s);
    return s;
  }
  function open(fields, now) {
    const s = createStream({ ...fields, viewer: token(), canTap: true }, now);
    return { viewer: s.viewer, remainingMs: s.expires - now, canTap: true };
  }
  const access = createDeskAccess({
    db,
    need,
    sessionHash,
    clock,
    streams,
    valid,
    token,
    open,
  });
  function live(s, now) {
    if (!s) return false;
    const waiting = !s.legacy && !s.seq;
    if (
      s.expires <= now ||
      (waiting
        ? now - s.started >= 15000
        : now - s.seenHost > 10000 ||
          (s.viewer && now - s.seenViewer > 10000)) ||
      !valid.get(s.sender, s.owner, now) ||
      (s.recipient && !valid.get(s.recipient, s.viewerId, now)) ||
      (!s.legacy && !access.alive(s, now))
    ) {
      streams.delete(s.installationId);
      return false;
    }
    return true;
  }
  const timer = setInterval(() => {
    const now = clock();
    access.cleanup(now);
    for (const s of streams.values()) live(s, now);
  }, 2000);
  timer.unref();
  const close = () => {
    clearInterval(timer);
    streams.clear();
    access.close();
  };
  function check(uid, b) {
    const { workspaceId, channelId, agentId } = b;
    need(
      [workspaceId, channelId, agentId].every(
        (v) => typeof v === "string" && v.length > 0 && v.length < 140,
      ),
      "请选择自己的执行电脑",
      403,
    );
    const target = computerAccess.select(
      { channel_id: channelId, sender_id: uid },
      agentId,
      {
        agentId,
        workspaceId,
        grantVersion: grant.get(workspaceId, agentId)?.version,
      },
    );
    need(
      target?.owner_id === uid && target.installation_id === b.installationId,
      "只支持本人电脑",
      403,
    );
    return target.version;
  }
  async function handle({ path, method, req, res, user, readJson, json }) {
    const match =
      /^\/api\/(computer\/)?desk-view\/(poll|options|connect|invite|redeem|revoke|start|publish|stop|join|frame|tap|permit)$/.exec(
        path,
      );
    if (!match) return false;
    const action = match[2],
      host = !!match[1];
    need(
      method === "POST" &&
        (action === "stop" ||
          host === ["poll", "start", "publish", "permit"].includes(action)),
      "不支持的请求",
      405,
    );
    const b = await readJson(req),
      uid = user.id,
      now = clock(),
      session = sessionHash(req);
    need(b && typeof b === "object" && !Array.isArray(b), "请求格式无效", 400);
    const login = valid.get(session, uid, now);
    need(login, "请重新登录", 401);
    const send = (out) => {
      res.setHeader("Cache-Control", "private, no-store");
      json(res, out);
      return true;
    };
    if (
      ["poll", "options", "connect", "invite", "redeem", "revoke"].includes(
        action,
      )
    ) {
      if (action === "poll") live(streams.get(b.installationId), now);
      if (action === "connect" || action === "redeem")
        for (const s of streams.values()) live(s, now);
      const result = access.request(action, b, uid, session, login.expires, now);
      if ((action==="connect" || action==="redeem") && b.preview===true && result.viewer) {
        const stream = [...streams.values()].find(v=>v.viewer===result.viewer && v.recipient===session);
        if (stream) {stream.controlling=false;stream.stage=0;result.preview=true;}
      }
      return send(result);
    }
    const list = Array.from(streams.values());
    const legacy = list.find((s) => s.legacy && s.owner === uid);
    if (action === "start") {
      const version = check(uid, b);
      need(!live(legacy, now), "已有分享，请先结束或稍后重试", 409);
      live(streams.get(b.installationId), now);
      const code = String(randomInt(10000000, 100000000)),
        expires = now + 300000;
      const s = createStream(
        {
          legacy: true,
          owner: uid,
          viewerId: uid,
          host: token(),
          code,
          expires,
          version,
          viewer: null,
          tries: 0,
          sender: session,
          channelId: b.channelId,
          agentId: b.agentId,
          workspaceId: b.workspaceId,
          installationId: b.installationId,
          canTap: b.allowTap === true,
        },
        now,
      );
      return send({ host: s.host, code, expires, remainingMs: expires - now });
    }
    const s =
      action === "join"
        ? legacy
        : list.find((v) =>
            host
              ? !!v.host &&
                v.host === b.host &&
                v.owner === uid &&
                v.sender === session
              : !!v.viewer &&
                v.viewer === b.viewer &&
                v.viewerId === uid &&
                v.recipient === session,
          );
    need(live(s, now), "桌面分享已结束", 410);
    if (action === "join") {
      need(!s.viewer && s.sender !== session, "请从本人另一台设备连接", 403);
      if (
        b.code !== s.code ||
        ["channelId", "agentId", "workspaceId"].some((k) => s[k] !== b[k])
      ) {
        if (++s.tries >= 5) streams.delete(s.installationId);
        need(false, "分享码或执行目标不匹配", 403);
      }
    }
    if (action === "stop") {
      if (host && s.grantId)
        access.request(
          "revoke",
          { channelId: s.channelId, grantId: s.grantId },
          uid,
          session,
          login.expires,
          now,
        );
      streams.delete(s.installationId);
      return send({ ok: true });
    }
    if (s.legacy) {
      try {
        need(check(uid, s) === s.version, "授权已变化", 410);
      } catch (e) {
        streams.delete(s.installationId);
        throw e;
      }
    }
    if (action === "join") {
      s.code = null;
      s.viewer = token();
      s.recipient = session;
      s.seenViewer = now;
      return send({
        viewer: s.viewer,
        remainingMs: s.expires - now,
        ...(s.canTap ? { canTap: true } : {}),
      });
    }
    const fresh = (seq) =>
      s.shown.has(seq) && seq > s.seq - (s.directTouch ? 20 : 3) && now - s.shown.get(seq) < 4000;
    const resolveTap = (result, reason) => {
      s.outcome = { tapSeq: s.pending.seq, tapResult: result };
      // No application labels, window titles or native diagnostics leave the PC.
      if (
        result === "blocked" &&
        ["busy", "target", "changed", "delayed"].includes(reason)
      )
        s.outcome.tapReason = reason;
      s.consumed = s.seq;
      s.ready = false;
      s.pending = null;
    };
    if (action === "tap") {
      need(s.canTap && s.controlling!==false, "本次只允许查看", 403);
      const pointer = b.pointer;
      if(pointer !== undefined) {
        need(s.pointerEnabled && !s.legacy && !s.grantId && s.viewerId===s.owner, "仅本人直连可操作",403);
        need(pointer && typeof pointer==="object" && !Array.isArray(pointer) &&
          b.text === undefined && (
            ((["move","click"].includes(pointer.kind) || (s.directTouch && ["double","right"].includes(pointer.kind))) && Object.keys(pointer).length===1) ||
            (pointer.kind==="drag" && Object.keys(pointer).length===3 &&
              [pointer.x,pointer.y].every(n=>Number.isFinite(n)&&n>=.01&&n<=.99) &&
              Number.isFinite(b.x) && Number.isFinite(b.y) && Math.hypot(pointer.x-b.x,pointer.y-b.y) >= .003) ||
            (pointer.kind==="wheel" && Object.keys(pointer).length===2 &&
              Number.isInteger(pointer.steps)&&pointer.steps!==0&&Math.abs(pointer.steps)<=6)
          ),"手势无效",400);
      }
      need(
        (b.focusSeq === undefined || (s.directTouch && b.text !== undefined && s.outcome?.editable &&
            s.outcome.tapSeq === b.focusSeq && b.x === s.fieldX && b.y === s.fieldY)) &&
        Object.keys(b).length === (b.focusSeq !== undefined ? 6 : b.text === undefined && pointer === undefined ? 4 : 5) &&
          Number.isSafeInteger(b.seq) &&
          [b.x, b.y].every((n) => Number.isFinite(n) && n >= 0.01 && n <= 0.99),
        "请点按画面中的按钮或链接",
        400,
      );
      need(
        s.ready &&
          !s.pending &&
          b.seq > s.consumed &&
          fresh(b.seq) &&
          now - s.seenHost < 4000,
        "请等待新画面再点按",
        409,
      );
      if (b.text !== undefined) {
        need(s.textEnabled && !s.legacy && !s.grantId && s.viewerId === s.owner, "本次连接不支持填入文字", 403);
        const editing=s.liveEdit && b.focusSeq!==undefined;
        need(s.stage===undefined || editing,"请先选择可编辑的输入框",403);
        need(typeof b.text === "string" && b.text.length <= 160 && (editing || b.text.trim()) &&
          !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(editing?b.text.replaceAll("\n",""):b.text), "输入内容不受支持", 400);
      }
      s.pending = {
        ...(b.text !== undefined ? { text:b.text, focused:b.focusSeq!==undefined } : {}),
        ...(pointer ? {pointer} : {}),
        seq: b.seq,
        x: b.x,
        y: b.y,
        ticket: token(),
        requested: now,
        delivered: false,
        permitted: false,
      };
      s.seenViewer = now;
      return send({ ok: true });
    }
    if (action === "permit") {
      const tap = s.pending;
      // This grant is single-use and cannot outlive the displayed frame or
      // survive viewer disconnection. Never retry after an uncertain outcome.
      need(
        s.canTap && tap?.delivered && tap.ticket === b.ticket && !tap.permitted,
        "点按已失效",
        409,
      );
      if (
        !s.ready ||
        s.controlling===false || tap.cancelled || !fresh(tap.seq) ||
        now - s.seenViewer >= 3000 ||
        now - tap.requested >= 3000
      )
        return send({ ok: false });
      tap.permitted = true;
      return send({ ok: true });
    }
    if (action === "publish") {
      s.seenHost = now;
      access.heartbeat(s, now);
      if (!s.legacy) {
        // An older PC can decline control at handshake, never upgrade it.
        if (!s.seq && b.allowTap === false) s.canTap = false;
        // Transport negotiation never enables control. Older phones still receive full frames.
        if (!s.seq && !s.grantId && s.viewerId===s.owner && s.stage!==undefined && b.adaptive===true)
          s.adaptive=true;
        if (!s.seq && s.canTap && !s.grantId && s.viewerId === s.owner && b.textInput === true)
          s.textEnabled = true;
        if (!s.seq && s.canTap && !s.grantId && s.viewerId===s.owner && b.ownerPointer===true)
          s.pointerEnabled=true;
        if(!s.seq && s.pointerEnabled && b.directTouch===true) s.directTouch=true;
        if(!s.seq && s.directTouch && s.textEnabled && b.liveEdit===true)s.liveEdit=true;
        if (!s.seq && !s.canTap && ["admin", "session", "displays", "unsupported"].includes(b.viewReason))
          s.viewReason = b.viewReason;
      }
      if (b.tapResult !== undefined) {
        const tap = s.pending;
        need(
          s.canTap &&
            tap?.delivered &&
            b.ticket === tap.ticket &&
            b.tapSeq === tap.seq &&
            (b.tapResult === "blocked" ||
              (b.tapResult === "done" && tap.permitted)),
          "点按结果已失效",
          409,
        );
        resolveTap(b.tapResult, b.tapReason);
        if (!tap.cancelled && s.directTouch && s.textEnabled && (tap.pointer?.kind==="click" || (s.liveEdit && tap.focused)) &&
            b.tapResult==="done" && b.editable===true) {
          s.outcome.editable=true;
          s.fieldX=tap.x; s.fieldY=tap.y;
        }
      }
      if (b.repeat !== undefined) {
        need((s.directTouch || s.adaptive) && b.repeat===s.seq && s.seq>0 && s.image && b.image===undefined,
          "请重新发送画面",409);
      }
      if (b.image !== undefined) {
        need(
          !!s.viewer &&
            typeof b.image === "string" &&
            b.image.length <= 120000 &&
            /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(b.image) &&
            Buffer.from(b.image, "base64").subarray(-2).toString("hex") ===
              "ffd9",
          "预览画面无效",
          400,
        );
        s.image = b.image;
        s.imageSeq = s.seq + 1;
      }
      if (b.image !== undefined || b.repeat !== undefined) {
        s.seq++;
        // This duration is relative. Host, viewer and server clocks need not agree.
        const age =
          Number.isSafeInteger(b.captureMs) && b.captureMs > 0
            ? Math.min(10000, b.captureMs)
            : 0;
        s.updated = now - age;
        s.ready = s.canTap && b.tapReady === true;
        if (!s.ready) {
          s.shown.clear();
          // A lost foreground invalidates the keyboard binding even if it later comes back.
          if (s.outcome?.editable) delete s.outcome.editable;
        }
        for (const seq of s.shown.keys()) if (!fresh(seq)) s.shown.delete(seq);
      }
      const status = { watching: !!s.viewer, seq: s.seq, ...(s.adaptive ? {adaptive:true,expanded:s.controlling===true} : {}), ...(s.directTouch ? {directTouch:true} : {}) };
      if (s.pending && !s.pending.delivered) {
        if (
          !s.ready ||
          !fresh(s.pending.seq) ||
          now - s.seenViewer >= 3000 ||
          now - s.pending.requested >= 3000
        )
          resolveTap("blocked", s.ready ? "delayed" : "changed");
        else {
          const { seq, x, y, ticket } = s.pending;
          s.pending.delivered = true;
          status.tap = { seq, x, y, ticket };
          if(s.pending.pointer)status.tap.pointer=s.pending.pointer;
          if (s.pending.text !== undefined) {
            status.tap.text = s.pending.text;
            if (s.pending.focused) status.tap.focused=true;
            delete s.pending.text;
          }
        }
      }
      return send(status);
    }
    s.seenViewer = now;
    if(s.stage!==undefined){
      need(Number.isSafeInteger(b.stage) && b.stage>=s.stage && typeof b.control==="boolean","画面状态已变化",409);
      if(b.stage>s.stage){
        if(s.pending?.delivered)s.pending.cancelled=true;
        else s.pending=null;
        s.stage=b.stage;s.controlling=b.control;s.consumed=s.seq;
        s.shown.clear();s.outcome=undefined;s.fieldX=s.fieldY=undefined;
      }
      need(s.controlling===b.control,"请重新进入桌面",409);
    }
    const tapReady =
      s.canTap && s.controlling!==false &&
      s.ready &&
      !s.pending &&
      s.seq > s.consumed &&
      now - s.updated < 3000;
    if (tapReady) s.shown.set(s.seq, s.updated);
    return send({
      image: (s.directTouch || s.adaptive) && s.imageSeq && b.imageSeq===s.imageSeq ? "" : s.image,
      ...(s.directTouch ? {directTouch:true,imageSeq:s.imageSeq} : {}),
      ...(s.adaptive ? {adaptive:true,imageSeq:s.imageSeq} : {}),
      ...(s.stage!==undefined ? {stage:s.stage,control:s.controlling} : {}),
      ...(s.liveEdit && s.stage!==undefined ? {liveEdit:true} : {}),
      seq: s.seq,
      ...(s.canTap
        ? {
            canTap: true,
            ...(s.textEnabled ? { textInput: true } : {}),
            ...(s.pointerEnabled ? {ownerPointer:true} : {}),
            tapReady,
            ...(s.adaptive && !tapReady && s.controlling ?
              {viewReason:s.pending || s.seq<=s.consumed || now-s.updated>=3000 ? "waiting" : "window"} : {}),
            frameAgeMs: s.seq ? Math.max(0, now - s.updated) : 0,
            ...s.outcome,
          }
        : s.legacy
          ? {}
          : { canTap: false, tapReady: false, ...(s.viewReason ? {viewReason:s.viewReason} : {}) }),
    });
  }
  return {
    handle,
    close,
    register: access.register,
    removeMembers: access.removeMembers,
  };
}
