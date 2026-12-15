import { useEffect, useRef, type RefObject } from "react";
import { api, ApiError } from "./api";
import type { Message } from "./types";

export function useMessageReads(
  root: RefObject<HTMLDivElement | null>,
  messages: Message[],
  channelId: string | null,
  userId: string | undefined,
  enabled: boolean,
  onChanged?: () => unknown,
) {
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const acknowledged = useRef("");
  const tail = messages.at(-1);
  const last = tail?.channel_id === channelId ? tail?.id : undefined;
  // Dismissing a conversation badge does not manufacture per-message receipts.
  useEffect(() => {
    if (!enabled || !channelId || !userId || !last) return;
    let active = true,
      busy = false,
      unsupported = false;
    const key = userId + ":" + channelId + ":" + last;
    const seen = async () => {
      if (
        !active ||
        busy ||
        unsupported ||
        acknowledged.current === key ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      )
        return;
      busy = true;
      try {
        await api("/channels/" + channelId + "/seen", "POST", {
          messageId: last,
        });
        acknowledged.current = key;
        if (active) void Promise.resolve(changed.current?.()).catch(() => {});
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) unsupported = true;
      } finally {
        busy = false;
      }
    };
    void seen();
    const timer = setInterval(() => void seen(), 2000);
    const wake = () => void seen();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [channelId, userId, enabled, last]);
  useEffect(() => {
    if (!enabled || !channelId || !userId || !root.current) return;
    const log = root.current,
      tracked = new Map<string, HTMLElement>(),
      sent = new Set<string>();
    let active = true,
      busy = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    for (const m of messages)
      if (
        m.sender_id !== userId &&
        m.reads?.some((r) => r.memberId === userId && r.readAt === null)
      ) {
        const el = document.getElementById("message-" + m.id);
        if (el) tracked.set(m.id, el);
      }
    const flush = async () => {
      if (
        !active ||
        busy ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      )
        return;
      const viewport = log.getBoundingClientRect();
      const ids = [...tracked]
        .filter(([id, el]) => {
          if (sent.has(id)) return false;
          const rect = el.getBoundingClientRect();
          const height =
            Math.min(rect.bottom, viewport.bottom) -
            Math.max(rect.top, viewport.top);
          const width =
            Math.min(rect.right, viewport.right) -
            Math.max(rect.left, viewport.left);
          return width > 0 && height >= Math.min(32, rect.height / 2);
        })
        .slice(0, 100)
        .map(([id]) => id);
      if (!ids.length) return;
      busy = true;
      ids.forEach((id) => sent.add(id));
      try {
        await api("/channels/" + channelId + "/read", "POST", {
          messageIds: ids,
        });
        if (active) void Promise.resolve(changed.current?.()).catch(() => {});
      } catch {
        ids.forEach((id) => sent.delete(id));
      } finally {
        busy = false;
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 350);
    };
    const observer = new IntersectionObserver(schedule, {
      root: log,
      threshold: [0],
    });
    for (const el of tracked.values()) observer.observe(el);
    const retry = setInterval(() => void flush(), 1500);
    log.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
      clearInterval(retry);
      observer.disconnect();
      log.removeEventListener("scroll", schedule);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [root, messages, channelId, userId, enabled]);
}
