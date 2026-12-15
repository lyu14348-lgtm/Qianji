import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Message } from "./types";

// Follow the latest message after the log is mounted and measured. Preserve a
// reader's position when history is prepended or they scroll away from the end.
export function useChatScroll(
  ref: RefObject<HTMLDivElement | null>,
  messages: Message[],
  channelId: string | null,
  active: boolean,
  userId?: string,
) {
  const position = useRef<{
    element: HTMLDivElement;
    channel: string | null;
    first?: string;
    last?: string;
    top: number;
    height: number;
    follow: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const log = ref.current;
    if (!active || !log || messages.length === 0) {
      if (log && !messages.length) log.scrollTop = 0;
      position.current = null;
      return;
    }
    const previous = position.current,
      first = messages[0]?.id,
      last = messages.at(-1)?.id;
    const initial =
      !previous ||
      previous.element !== log ||
      previous.channel !== channelId ||
      !previous.last;
    const prepended =
      !initial && previous.first !== first && previous.last === last;
    const follow =
      initial ||
      (!prepended &&
        (previous.follow ||
          (previous.last !== last && messages.at(-1)?.sender_id === userId)));
    if (prepended)
      log.scrollTop = previous.top + log.scrollHeight - previous.height;
    else if (follow) log.scrollTop = log.scrollHeight;
    const current = {
      element: log,
      channel: channelId,
      first,
      last,
      top: log.scrollTop,
      height: log.scrollHeight,
      follow,
    };
    position.current = current;
    const remember = () => {
      current.top = log.scrollTop;
      current.height = log.scrollHeight;
      current.follow = log.scrollHeight - log.clientHeight - log.scrollTop < 64;
    };
    const settle = () => {
      if (current.follow) log.scrollTop = log.scrollHeight;
      current.top = log.scrollTop;
      current.height = log.scrollHeight;
    };
    const frame = requestAnimationFrame(settle);
    const resize = new ResizeObserver(settle);
    resize.observe(log);
    for (const child of log.children) resize.observe(child);
    log.addEventListener("scroll", remember, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      log.removeEventListener("scroll", remember);
    };
  }, [ref, messages, channelId, active, userId]);
}
