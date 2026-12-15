import { useRef } from "react";
import { Info, X } from "@phosphor-icons/react";
import { t as tr } from "./i18n";
export function HelpButton({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="help-link"
        onClick={() => dialog.current?.showModal()}
      >
        <Info size={18} />
        {tr(title)}
      </button>
      <dialog
        ref={dialog}
        className="help-dialog"
        aria-label={tr(title)}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header>
          <h3>{tr(title)}</h3>
          <button
            type="button"
            className="icon-button"
            aria-label={tr("关闭说明")}
            onClick={() => dialog.current?.close()}
          >
            <X size={20} />
          </button>
        </header>
        <div className="help-copy">{children}</div>
        <button
          type="button"
          className="primary"
          onClick={() => dialog.current?.close()}
        >
          {tr("知道了")}
        </button>
      </dialog>
    </>
  );
}
