import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import "./desk.css";

type Computer = { name: string; installationId: string; online: boolean };
type Options = {
  group: boolean;
  computers: Computer[];
  members: { name: string; id: string }[];
  grants: { id: string; memberId: string; remainingMs: number }[];
  received: { id: string; name: string }[];
};
type Session = { viewer: string; preview: boolean; remainingMs: number };
type Frame = {
  image: string;
  imageSeq?: number;
  seq: number;
  stage: number;
  control: boolean;
  directTouch?: boolean;
  ownerPointer?: boolean;
  liveEdit?: boolean;
  editable?: boolean;
  tapReady: boolean;
  tapSeq?: number;
  tapResult?: string;
  canTap: boolean;
  frameAgeMs: number;
};
type Point = { x: number; y: number };
const post = <T,>(action: string, data: object) =>
  api<T>("/desk-view/" + action, "POST", data);
const stop = (viewer: string) => void post("stop", { viewer }).catch(() => {});

export default function PhoneDesk({
  channelId,
  en,
}: {
  channelId: string;
  en: boolean;
}) {
  const t = (a: string, b: string) => (en ? b : a);
  const [opts, setOpts] = useState<Options>(),
    [pc, setPC] = useState(""),
    [member, setMember] = useState(""),
    [minutes, setMinutes] = useState("15"),
    [code, setCode] = useState(""),
    [invite, setInvite] = useState(""),
    [error, setError] = useState(""),
    [session, setSession] = useState<Session>(),
    [joining, setJoining] = useState(false);
  const generation = useRef(0);
  async function load(auto = false) {
    const id = generation.current;
    try {
      const list = await post<Options>("options", { channelId });
      if (id !== generation.current) return;
      setOpts(list);
      const online = list.computers.filter((c) => c.online);
      if (auto && online.length === 1)
        void connect({ installationId: online[0].installationId });
    } catch (e) {
      if (id === generation.current) setError((e as Error).message);
    }
  }
  async function connect(data: {
    installationId?: string;
    grantId?: string;
    code?: string;
  }) {
    if (joining) return;
    const id = ++generation.current;
    setJoining(true);
    setError("");
    setCode("");
    setInvite("");
    setPC(data.installationId || "");
    setSession(undefined);
    try {
      const s = await post<Session>(data.code ? "redeem" : "connect", {
        channelId,
        ...data,
        preview: true,
      });
      if (id !== generation.current || !s.preview || document.hidden) {
        stop(s.viewer);
        if (!s.preview) throw Error(t("请升级协作服务", "Update your server"));
        return;
      }
      setSession(s);
    } catch (e) {
      if (id === generation.current) setError((e as Error).message);
    } finally {
      if (id === generation.current) setJoining(false);
    }
  }
  useEffect(() => {
    void load(true);
    function pause() {
      generation.current++;
      setSession(undefined);
      setJoining(false);
      setCode("");
      setInvite("");
      setOpts(undefined);
    }
    function visible() {
      if (document.hidden) pause();
      else void load();
    }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("qianji-pause", pause);
    window.addEventListener("qianji-resume", resume);
    function resume() {
      if (!document.hidden) void load();
    }
    return () => {
      generation.current++;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("qianji-pause", pause);
      window.removeEventListener("qianji-resume", resume);
    };
  }, []);
  async function share(grantId?: string) {
    const id = generation.current;
    setError("");
    setInvite("");
    try {
      if (grantId) await post("revoke", { channelId, grantId });
      else {
        const res = await post<{ code: string }>("invite", {
          channelId,
          installationId: pc,
          memberId: member,
          minutes: Number(minutes),
        });
        if (id === generation.current) setInvite(res.code);
      }
      if (id === generation.current) void load();
    } catch (e) {
      if (id === generation.current) setError((e as Error).message);
    }
  }
  const online = opts?.computers.filter((c) => c.online) ?? [];
  return (
    <div className="phone-desk">
      {error && <p role="alert">{error}</p>}
      {((!opts && !error) || joining) && <p>{t("正在连接…", "Connecting…")}</p>}
      {session && (
        <Stream
          key={session.viewer}
          viewer={session.viewer}
          en={en}
          onEnd={(msg) => {
            setSession(undefined);
            setError(msg);
            void load();
          }}
        />
      )}
      {opts && !online.length && !session && (
        <p>
          {t(
            "暂无在线电脑。请在电脑上打开千机并登录同一账号。",
            "Open Qianji on your computer with the same account.",
          )}
        </p>
      )}
      {!joining &&
        (!session || online.length > 1) &&
        online.map((c) => (
          <button
            key={c.installationId}
            className="wk-secondary"
            disabled={!!session && pc === c.installationId}
            onClick={() => void connect({ installationId: c.installationId })}
          >
            {c.name}
          </button>
        ))}
      {opts?.group && (
        <details>
          <summary>{t("群成员限时访问", "Timed group access")}</summary>
          {pc && opts.members.length > 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void share();
              }}
            >
              <select
                required
                aria-label={t("成员", "Member")}
                value={member}
                onChange={(e) => {
                  setMember(e.target.value);
                  setInvite("");
                }}
              >
                <option value="">{t("选择成员", "Select member")}</option>
                {opts.members.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <label>
                {t("有效分钟数", "Minutes")}
                <input
                  required
                  type="number"
                  min="1"
                  max="1440"
                  value={minutes}
                  onChange={(e) => {
                    setMinutes(e.target.value);
                    setInvite("");
                  }}
                />
              </label>
              <button className="wk-action">
                {t("生成授权码", "Get code")}
              </button>
              {invite && (
                <output>
                  {invite} ·{" "}
                  {t(
                    "仅告诉所选成员。返回聊天后，对方即可连接。",
                    "Only share with this member. Return to chat to release the screen.",
                  )}
                </output>
              )}
            </form>
          )}
          {opts.grants.map((g) => (
            <button key={g.id} onClick={() => void share(g.id)}>
              {t("撤销授权", "Revoke")} ·{" "}
              {opts.members.find((m) => m.id === g.memberId)?.name}
            </button>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void connect({ code });
            }}
          >
            <input
              required
              aria-label={t("授权码", "Access code")}
              placeholder={t("4 位授权码", "4-digit code")}
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button className="wk-secondary" disabled={joining}>
              {t("连接", "Connect")}
            </button>
          </form>
          {opts.received.map((g) => (
            <button key={g.id} onClick={() => void connect({ grantId: g.id })}>
              {g.name}
            </button>
          ))}
        </details>
      )}
    </div>
  );
}

function Stream({
  viewer,
  en,
  onEnd,
}: {
  viewer: string;
  en: boolean;
  onEnd: (msg: string) => void;
}) {
  const surface = useRef<HTMLDivElement>(null),
    image = useRef<HTMLImageElement>(null),
    keyboard = useRef<HTMLTextAreaElement>(null);
  const [full, setFull] = useState(false),
    [note, setNote] = useState(""),
    [ready, setReady] = useState(false);
  const stage = useRef(0),
    latest = useRef(onEnd);
  latest.current = onEnd;
  useEffect(() => {
    const box = surface.current!,
      img = image.current!,
      input = keyboard.current!;
    let closed = false,
      timer = 0,
      frame: Frame | undefined,
      received = 0,
      seq = 0,
      pending = 0;
    let focus: { point: Point; seq: number } | undefined,
      draft = "",
      sent = "",
      composing = false;
    let zoom = 1,
      dx = 0,
      dy = 0,
      down: Point | undefined,
      started = 0,
      drag = false,
      swiped = false;
    let pair:
      | { a: Point; b: Point; scale: number; left: number; top: number }
      | undefined;
    const text = (a: string, b: string) => (en ? b : a);
    const clear = () => {
      focus = undefined;
      input.blur();
      input.value = sent = draft = "";
      composing = false;
    };
    function paint() {
      dx = Math.max(
        (-box.clientWidth * (zoom - 1)) / 2,
        Math.min(dx, (box.clientWidth * (zoom - 1)) / 2),
      );
      dy = Math.max(
        (-box.clientHeight * (zoom - 1)) / 2,
        Math.min(dy, (box.clientHeight * (zoom - 1)) / 2),
      );
      img.style.transform =
        "translate(" + dx + "px," + dy + "px) scale(" + zoom + ")";
    }
    function toggle() {
      stage.current++;
      frame = undefined;
      pending = 0;
      clear();
      zoom = 1;
      dx = dy = 0;
      paint();
      setNote("");
      setFull(!!(stage.current % 2));
    }
    function back(e: Event) {
      if (stage.current % 2) {
        e.preventDefault();
        toggle();
      }
    }
    function send(point: Point, extra: object) {
      if (
        closed ||
        pending ||
        !frame?.tapReady ||
        !frame.control ||
        frame.stage !== stage.current ||
        document.hidden ||
        Date.now() - received + frame.frameAgeMs > 2600
      )
        return;
      const n = (pending = frame.seq),
        revision = stage.current;
      frame.tapReady = false;
      void post("tap", { viewer, seq: n, ...point, ...extra }).catch(
        (e: Error) => {
          if (!closed && revision === stage.current && pending === n) {
            pending = 0;
            clear();
            setNote(e.message);
          }
        },
      );
    }
    async function poll() {
      if (closed) return;
      const revision = stage.current;
      try {
        const when = Date.now();
        const f = await post<Frame>("frame", {
          viewer,
          stage: revision,
          control: !!(revision % 2),
          imageSeq: seq,
        });
        if (closed) return;
        if (f.stage === stage.current) {
          if (f.image) {
            const next = new Image();
            next.src = "data:image/jpeg;base64," + f.image;
            await next.decode();
            if (closed) return;
            if (revision === stage.current) {
              img.src = next.src;
              seq = f.imageSeq || 0;
              setReady(true);
            }
          }
          if (revision === stage.current) {
            received = when;
            frame = f;
            if (f.control && !f.canTap)
              setNote(
                text("电脑当前不支持操作", "Computer control unavailable"),
              );
            if (pending && f.tapSeq === pending) {
              pending = 0;
              if (f.tapResult === "blocked") {
                clear();
                setNote(
                  text(
                    "请在电脑上选择可操作的普通窗口",
                    "Choose a supported window",
                  ),
                );
              } else if (f.liveEdit && f.editable && focus) {
                focus.seq = f.tapSeq;
                input.focus({ preventScroll: true });
              } else clear();
            }
            if (
              focus?.seq &&
              !pending &&
              !composing &&
              sent !== draft &&
              f.tapReady
            ) {
              const value = draft;
              send(focus.point, { text: value, focusSeq: focus.seq });
              if (pending) sent = value;
            }
          }
        }
        timer = window.setTimeout(
          poll,
          Math.max(
            8,
            (stage.current % 2 ? (pending ? 48 : 80) : 200) -
              (Date.now() - when),
          ),
        );
      } catch (e) {
        if (!closed) latest.current((e as Error).message);
      }
    }
    const point = (p: Point) => {
      const rect = img.getBoundingClientRect();
      const w = Math.min(
        rect.width,
        (rect.height * img.naturalWidth) / img.naturalHeight,
      );
      const h = (w * img.naturalHeight) / img.naturalWidth;
      const x = (p.x - rect.left - (rect.width - w) / 2) / w,
        y = (p.y - rect.top - (rect.height - h) / 2) / h;
      return x >= 0.01 && x <= 0.99 && y >= 0.01 && y <= 0.99
        ? { x, y }
        : undefined;
    };
    const pos = (p: Touch) => ({ x: p.clientX, y: p.clientY });
    const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
    function start(e: TouchEvent) {
      if (!(stage.current % 2)) return;
      if (e.touches.length === 2) {
        down = undefined;
        pair = {
          a: pos(e.touches[0]),
          b: pos(e.touches[1]),
          scale: zoom,
          left: dx,
          top: dy,
        };
        return;
      }
      if (e.touches.length !== 1) {
        pair = undefined;
        down = undefined;
        return;
      }
      down = pos(e.touches[0]);
      drag = swiped = false;
      started = Date.now();
      setNote("");
    }
    function move(e: TouchEvent) {
      if (!(stage.current % 2)) return;
      e.preventDefault();
      const a = pos(e.touches[0]);
      if (pair && e.touches.length === 2) {
        const b = pos(e.touches[1]),
          ratio = dist(a, b) / Math.max(1, dist(pair.a, pair.b));
        if (pair.scale === 1 && Math.abs(ratio - 1) < 0.08 && zoom === 1)
          return;
        zoom = Math.max(1, Math.min(5, pair.scale * ratio));
        dx = pair.left + (a.x + b.x - pair.a.x - pair.b.x) / 2;
        dy = pair.top + (a.y + b.y - pair.a.y - pair.b.y) / 2;
        paint();
      } else if (down && dist(a, down) > 6) {
        if (!swiped) drag = Date.now() - started > 320;
        swiped = true;
        const to = point(a);
        if (!drag && zoom > 1) {
          dx += a.x - down.x;
          dy += a.y - down.y;
          down = a;
          paint();
        } else if (!drag && to && frame?.ownerPointer)
          send(to, { pointer: { kind: "move" } });
      }
    }
    function end(e: TouchEvent) {
      if (!(stage.current % 2)) return;
      e.preventDefault();
      const p = pos(e.changedTouches[0]);
      if (pair) {
        const dy =
          p.y - (dist(p, pair.a) < dist(p, pair.b) ? pair.a : pair.b).y;
        const from = point(pair.a);
        if (
          zoom === 1 &&
          pair.scale === 1 &&
          from &&
          Math.abs(dy) > 10 &&
          frame?.ownerPointer
        )
          send(from, {
            pointer: {
              kind: "wheel",
              steps: Math.sign(dy) * Math.min(6, Math.ceil(Math.abs(dy) / 32)),
            },
          });
        pair = undefined;
        return;
      }
      if (!down) return;
      const from = point(down),
        to = point(p);
      down = undefined;
      if (!from || pending || !frame?.tapReady) return;
      clear();
      if (drag && to && frame.ownerPointer)
        send(from, { pointer: { kind: "drag", ...to } });
      else if (!swiped) {
        if (frame.directTouch) {
          const kind = Date.now() - started > 500 ? "right" : "click";
          if (kind === "click" && frame.liveEdit)
            focus = { point: from, seq: 0 };
          send(from, { pointer: { kind } });
        } else send(from, {});
      }
    }
    function cancel() {
      down = pair = undefined;
    }
    function change() {
      if (focus?.seq) draft = input.value;
    }
    function begin() {
      composing = true;
    }
    function finish() {
      composing = false;
      change();
    }
    function expand() {
      if (!(stage.current % 2) && img.src) toggle();
    }
    box.addEventListener("click", expand);
    box.addEventListener("touchstart", start);
    box.addEventListener("touchmove", move, { passive: false });
    box.addEventListener("touchend", end, { passive: false });
    box.addEventListener("touchcancel", cancel);
    input.addEventListener("compositionstart", begin);
    input.addEventListener("compositionend", finish);
    input.addEventListener("input", change);
    window.addEventListener("qianji-back", back, true);
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
      stop(viewer);
      clear();
      window.removeEventListener("qianji-back", back, true);
      box.removeEventListener("click", expand);
      box.removeEventListener("touchstart", start);
      box.removeEventListener("touchmove", move);
      box.removeEventListener("touchend", end);
      box.removeEventListener("touchcancel", cancel);
      input.removeEventListener("compositionstart", begin);
      input.removeEventListener("compositionend", finish);
      input.removeEventListener("input", change);
    };
  }, [viewer, en]);
  return (
    <div className={"desk-stage" + (full ? " expanded" : "")} ref={surface}>
      {!ready && <span>{en ? "Connecting…" : "正在连接…"}</span>}
      <img
        ref={image}
        hidden={!ready}
        draggable={false}
        alt={en ? "Computer desktop" : "电脑桌面"}
      />
      <textarea
        aria-label={en ? "Remote input" : "远程输入"}
        maxLength={160}
        autoComplete="off"
        spellCheck={false}
        ref={keyboard}
      />
      {note && <small role="status">{note}</small>}
    </div>
  );
}
