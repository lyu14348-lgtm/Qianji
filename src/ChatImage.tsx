import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DownloadSimple,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
  X,
} from "@phosphor-icons/react";
import { getApiUser } from "./api";
import { useLanguage } from "./i18n";
import type { Attachment } from "./types";
import "./chat-image.css";

// The authenticated file endpoint serves untyped downloads. Never embed it
// directly or let a renamed document (including SVG) supply a preview URL.
function matchesImage(bytes: Uint8Array, type: string) {
  const tag = (offset: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (type === "png")
    return (
      tag(0) === "\x89PNG" && tag(4) === "\r\n\x1a\n" && tag(12) === "IHDR"
    );
  if (type === "jpeg")
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return (
    type === "webp" &&
    tag(0) === "RIFF" &&
    tag(8) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(tag(12))
  );
}

export function ChatImage({
  file,
  userId,
}: {
  file: Attachment;
  userId: string;
}) {
  const type = /\.(png|jpe?g|webp)$/i
    .exec(file.name)?.[1]
    .toLowerCase()
    .replace(/^jpg$/, "jpeg");
  if (
    !type ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > 10 * 1024 * 1024
  )
    return null;
  return (
    <Preview
      key={[userId, file.id, file.sha256, type].join("/")}
      file={file}
      userId={userId}
      type={type}
    />
  );
}

function Preview({
  file,
  userId,
  type,
}: {
  file: Attachment;
  userId: string;
  type: string;
}) {
  const en = useLanguage() === "en";
  const holder = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const { id, size, name, sha256 } = file;
  const path = "/api/files/" + encodeURIComponent(id);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    async function load() {
      if (userId !== getApiUser()) return;
      const response = await fetch(path, {
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "X-TB-Request": "1", "X-TB-User": userId },
        signal,
      });
      const length = response.headers.get("Content-Length");
      if (!response.ok || (length !== null && Number(length) !== size))
        throw new Error();
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== size || !matchesImage(bytes, type))
        throw new Error();
      if (crypto.subtle && sha256) {
        const hash = new Uint8Array(
          await crypto.subtle.digest("SHA-256", bytes),
        );
        if (
          Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !==
          sha256.toLowerCase()
        )
          throw new Error();
      }
      if (signal.aborted || userId !== getApiUser()) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "image/" + type }));
      setSrc(url);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || signal.aborted) return;
        observer.disconnect();
        void load().catch(() => {
          if (!signal.aborted) setSrc("");
        });
      },
      { rootMargin: "250px" },
    );
    observer.observe(holder.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [userId, path, size, sha256, type]);
  const view = (en ? "View image " : "查看大图 ") + name;
  return (
    <div className="chat-image" ref={holder}>
      {src ? (
        <button
          className="chat-image-thumb"
          type="button"
          aria-label={view}
          aria-haspopup="dialog"
          onClick={() => setOpened(true)}
        >
          <img src={src} alt={name} onError={() => setSrc("")} />
          <span>
            <MagnifyingGlassPlus size={15} /> {en ? "View" : "查看大图"}
          </span>
        </button>
      ) : src === null ? (
        <div className="chat-image-loading" aria-hidden="true" />
      ) : (
        <small>{en ? "Preview unavailable" : "无法预览此图片"}</small>
      )}
      {opened && src && (
        <Viewer
          src={src}
          name={name}
          path={path}
          close={() => setOpened(false)}
        />
      )}
    </div>
  );
}

function Viewer({
  src,
  name,
  path,
  close,
}: {
  src: string;
  name: string;
  path: string;
  close: () => void;
}) {
  const en = useLanguage() === "en";
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1);
  const [zoomed, setZoomed] = useState(false);
  const scale = zoomed ? 220 : 100;
  const toggle = () => setZoomed((value) => !value);
  const zoomLabel = zoomed
    ? en
      ? "Fit to window"
      : "适应窗口"
    : en
      ? "Zoom in"
      : "放大";
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    const view = stage.current!;
    view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
    view.scrollTop = (view.scrollHeight - view.clientHeight) / 2;
  }, [ratio, zoomed]);
  return createPortal(
    <dialog
      ref={dialog}
      className="chat-image-viewer"
      aria-label={(en ? "Image preview " : "图片预览 ") + name}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <header>
        <strong title={name}>{name}</strong>
        <button
          type="button"
          aria-label={zoomLabel}
          title={zoomLabel}
          onClick={toggle}
        >
          {zoomed ? (
            <MagnifyingGlassMinus size={21} />
          ) : (
            <MagnifyingGlassPlus size={21} />
          )}
        </button>
        <a href={path} download={name}>
          <DownloadSimple size={20} />
          {en ? "Save as" : "另存为"}
        </a>
        <button
          type="button"
          aria-label={en ? "Close preview" : "关闭预览"}
          onClick={close}
        >
          <X size={22} />
        </button>
      </header>
      <div
        ref={stage}
        className="chat-image-stage"
        tabIndex={zoomed ? 0 : -1}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <button
          type="button"
          className={zoomed ? "is-zoomed" : ""}
          style={{
            width: `min(${scale}cqw, ${scale * ratio}cqh)`,
            aspectRatio: ratio,
          }}
          aria-label={zoomLabel + " " + name}
          onClick={toggle}
        >
          <img
            src={src}
            alt={name}
            draggable={false}
            onLoad={({ currentTarget: img }) =>
              setRatio(img.naturalWidth / img.naturalHeight)
            }
          />
        </button>
      </div>
    </dialog>,
    document.body,
  );
}
