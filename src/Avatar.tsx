import { UsersThree, Info, UserCircle } from "@phosphor-icons/react";
import { useState } from "react";
import { t as tr } from "./i18n";
import type { Member, State } from "./types";
export function Avatar({
  member,
  group = false,
  onClick,
  size = "normal",
}: {
  member?: Member | State["me"];
  group?: boolean;
  onClick?: () => void;
  size?: "normal" | "large" | "small";
}) {
  // Older chat payloads can omit the provider. Only built-in IDs are
  // authoritative here, never an editable display name or a human profile.
  const agent =
    member && "kind" in member && member.kind === "agent" ? member : undefined;
  const provider =
    agent?.provider ||
    (agent && /^agent-(codex|antigravity|qoder)$/.exec(agent.id)?.[1]);
  const [failedUrl, setFailedUrl] = useState("");
  const custom = member?.avatarUrl;
  const systemMember = !!member && "kind" in member && member.kind === "system";
  const content = group ? (
    <UsersThree size={23} weight="duotone" />
  ) : systemMember ? (
    <Info size={22} />
  ) : custom && custom !== failedUrl ? (
    <img
      className="portrait-image"
      src={custom}
      onError={() => setFailedUrl(custom)}
      alt=""
    />
  ) : provider && ["codex", "antigravity", "qoder"].includes(provider) ? (
    <img
      className={provider === "antigravity" ? "" : "monochrome-logo"}
      src={(import.meta.env.MODE === "android" ? "/harmony/" : "/assets/") + provider + ".png"}
      alt=""
    />
  ) : (
    member?.name?.slice(0, 1) || <UserCircle size={26} />
  );
  const cls = `avatar ${group ? "group" : provider ? "agent" : systemMember ? "system" : "human"} ${size}`;
  return onClick ? (
    <button
      className={cls}
      onClick={onClick}
      aria-label={group ? tr("群聊信息") : `@${member?.name || tr("成员")}`}
    >
      {content}
    </button>
  ) : (
    <span className={cls}>{content}</span>
  );
}
