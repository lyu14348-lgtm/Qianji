import { t as tr } from "./i18n";
import { useState, useEffect } from "react";
import {
  Minus,
  Square,
  SquaresFour,
  PushPin,
  X,
  DesktopTower,
} from "@phosphor-icons/react";
export function WindowBar() {
  const [state, setState] = useState({
    maximized: false,
    pinned: false,
    resident: false,
  });
  const desktop = window.threeBodyDesktop;
  useEffect(() => {
    let live = true;
    const update = () =>
      void desktop
        ?.state()
        .then((value) => {
          if (live) setState(value);
        })
        .catch(() => {});
    update();
    window.addEventListener("focus", update);
    return () => {
      live = false;
      window.removeEventListener("focus", update);
    };
  }, [desktop]);
  if (!desktop) return null;
  return (
    <header className="window-bar">
      <span>{tr("千机 · Qianji")}</span>
      <div>
        <button
          title={tr("关闭窗口后常驻后台")}
          aria-pressed={state.resident}
          onClick={() => void desktop.action("resident").then(setState)}
        >
          <DesktopTower
            size={16}
            weight={state.resident ? "fill" : "regular"}
          />
        </button>
        <button
          title={tr("置顶")}
          aria-pressed={state.pinned}
          onClick={() => void desktop.action("pin").then(setState)}
        >
          <PushPin size={15} weight={state.pinned ? "fill" : "regular"} />
        </button>
        <button
          title={tr("最小化")}
          onClick={() => void desktop.action("minimize").then(setState)}
        >
          <Minus size={17} />
        </button>
        <button
          title={state.maximized ? tr("还原窗口") : tr("最大化")}
          onClick={() => void desktop.action("maximize").then(setState)}
        >
          {state.maximized ? <SquaresFour size={15} /> : <Square size={15} />}
        </button>
        <button
          className="close-window"
          title={tr("关闭")}
          onClick={() => void desktop.action("close")}
        >
          <X size={17} />
        </button>
      </div>
    </header>
  );
}
