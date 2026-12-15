import { useEffect, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { Avatar } from "./Avatar";
import { useLanguage } from "./i18n";
import type { Channel, State } from "./types";

type Arrival = { key: string; channel: string };
const latest = (c: Channel) => c.last?.id ?? c.last?.created ?? "";
export function DirectAlerts({
  state,
  viewing,
  covered,
  open,
}: {
  state: State;
  viewing: string | null;
  covered: boolean;
  open: (id: string) => void;
}) {
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const language = useLanguage();
  const previous = useRef<State | null>(null);
  const current = useRef({ state, open });
  current.current = { state, open };
  const me = state.me.id;
  useEffect(() => {
    const api = window.threeBodyDesktop;
    const off = api?.onDirectOpen?.((id) => {
      const ctx = current.current;
      if (
        ctx.state.me.id === me &&
        ctx.state.channels.some((c) => c.kind === "direct" && c.id === id)
      )
        ctx.open(id);
    });
    return () => {
      off?.();
      void api?.dismissDirect?.().catch(() => {});
    };
  }, [me]);
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (!before || before.me.id !== me) {
      setArrival(null);
      return;
    }
    const active =
      document.visibilityState === "visible" && document.hasFocus();
    const prior = new Map(
      before.channels.filter((c) => c.kind === "direct").map((c) => [c.id, c]),
    );
    const unread = state.channels.filter(
      (c) => c.kind === "direct" && c.unread && c.last?.sender_id !== me,
    );
    for (const c of prior.values())
      if (c.unread && !unread.some((n) => n.id === c.id)) {
        void window.threeBodyDesktop?.dismissDirect?.(c.id).catch(() => {});
      }
    const fresh = unread
      .filter((c) => {
        const old = prior.get(c.id);
        if (!c.last || !latest(c) || (old && latest(old) === latest(c)))
          return false;
        if (
          old?.last?.seq != null &&
          c.last.seq != null &&
          c.last.seq <= old.last.seq
        )
          return false;
        return !active || c.id !== viewing;
      })
      .sort((a, b) =>
        (b.last?.created || "").localeCompare(a.last?.created || ""),
      );
    for (const c of fresh)
      if (!active)
        void window.threeBodyDesktop
          ?.notifyDirect?.(c.id, language)
          .catch(() => {});
    if (fresh.length && active && !covered) {
      setArrival({ key: latest(fresh[0]), channel: fresh[0].id });
    } else
      setArrival((a) =>
        a &&
        !covered &&
        a.channel !== viewing &&
        unread.some((c) => c.id === a.channel)
          ? a
          : null,
      );
  }, [state, me, viewing, covered, language]);
  useEffect(() => {
    if (!arrival) return;
    const timer = setTimeout(() => setArrival(null), 5500);
    return () => clearTimeout(timer);
  }, [arrival]);
  const channel = state.channels.find(
    (c) => c.id === arrival?.channel && c.kind === "direct" && c.unread,
  );
  if (!channel || covered || channel.id === viewing) return null;
  const sender = state.members.find((m) => m.id === channel.last?.sender_id);
  return (
    <aside className="direct-alert" aria-live="polite">
      <button
        type="button"
        className="direct-open"
        onClick={() => {
          open(channel.id);
          setArrival(null);
        }}
      >
        <Avatar member={sender} size="small" />
        <span>
          <strong>{sender?.name || channel.name}</strong>
          <small>
            {language === "en" ? "New private message" : "发来一条私信"}
          </small>
        </span>
      </button>
      <button
        type="button"
        aria-label={language === "en" ? "Dismiss reminder" : "关闭提醒"}
        onClick={() => setArrival(null)}
      >
        <X size={17} />
      </button>
    </aside>
  );
}
