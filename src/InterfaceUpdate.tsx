import { useEffect, useRef, useState } from "react";
import { ArrowClockwise } from "@phosphor-icons/react";
import { version } from "../package.json";
import { newerInterface } from "../desktop/ui-release.mjs";
import { useLanguage } from "./i18n";

export function InterfaceUpdate({ paused }: { paused: boolean }) {
  const [next, setNext] = useState<string | null>(null);
  const [later, setLater] = useState("");
  const [checking, setChecking] = useState(false);
  const canRefresh = useRef(false);
  useEffect(() => {
    canRefresh.current = !paused;
    return () => {
      canRefresh.current = false;
    };
  }, [paused]);
  const en = useLanguage() === "en";
  useEffect(() => {
    let alive = true;
    async function check() {
      const available = await newerInterface(location.origin, version);
      if (alive) setNext(available);
    }
    void check();
    const timer = setInterval(check, 30 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  if (!next || next === later || paused) return null;
  return (
    <aside className="interface-update" role="status">
      <ArrowClockwise size={20} aria-hidden />
      <div>
        <strong>
          {en ? "Interface update available" : "千机有新版界面"} · {next}
        </strong>
        <div>
          {en
            ? "Refresh now or use it next time you open Qianji."
            : "刷新即可更新，或下次启动时自动使用新版。"}
        </div>
      </div>
      <button disabled={checking} onClick={() => setLater(next)}>
        {en ? "Later" : "稍后"}
      </button>
      <button
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          const available = await newerInterface(location.origin, version);
          if (
            canRefresh.current &&
            available === next &&
            !document.querySelector("dialog[open], [aria-modal=true]")
          ) {
            location.reload();
          } else {
            setNext(available);
            setChecking(false);
          }
        }}
      >
        {en ? "Refresh" : "立即更新"}
      </button>
    </aside>
  );
}
