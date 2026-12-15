import { useEffect, useRef, useState } from "react";
import {
  DeviceMobile,
  MonitorPlay,
  StopCircle,
  Users,
} from "@phosphor-icons/react";
import { useLanguage } from "./i18n";

type Preview = Awaited<
  ReturnType<NonNullable<NonNullable<Window["threeBodyDesktop"]>["deskShare"]>>
>;

function remaining(expires: number) {
  const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    ...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []),
    pad(Math.floor(seconds / 60) % 60),
    pad(seconds % 60),
  ].join(":");
}

export function DeskShare() {
  const desk = window.threeBodyDesktop?.deskShare;
  const en = useLanguage() === "en";
  const t = (zh: string, other: string) => (en ? other : zh);
  const [info, setInfo] = useState<Preview>({ phase: "off" });
  const generation = useRef(0);
  useEffect(() => {
    if (!desk) return;
    const refresh = async () => {
      const current = ++generation.current;
      try {
        const next = await desk("status");
        if (generation.current === current) setInfo(next);
      } catch {
        if (generation.current === current) setInfo({ phase: "unavailable" });
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => {
      generation.current++;
      window.clearInterval(timer);
    };
  }, [desk]);
  if (!desk) return null;
  const stop = async () => {
    const current = ++generation.current;
    try {
      const next = await desk("stop");
      if (generation.current === current) setInfo(next);
    } catch {
      if (generation.current === current) setInfo({ phase: "unavailable" });
    }
  };
  const active = info.phase === "sharing" || info.phase === "connecting";
  const warning =
    info.phase === "unavailable"
      ? t(
          "暂时无法读取状态，请确认电脑版已更新。共享时按 Esc 即可结束。",
          "Check that the desktop app is up to date. Press Esc to stop sharing.",
        )
      : info.reason === "uncertain"
        ? t(
            "共享已停止。请先核对最后一次点按是否生效。",
            "Sharing stopped. Check the last tap before trying again.",
          )
        : info.reason === "protected"
          ? t(
              "为保护隐私，共享已停止。请关闭敏感窗口，并保持屏幕顶部的停止按钮可见。",
              "Sharing stopped for privacy. Close sensitive windows and keep the stop control visible.",
            )
          : info.reason === "expired"
            ? t("本次访问已到期。", "This session has expired.")
            : info.reason === "network" && !info.online
              ? t("连接中断，正在重试。", "Connection lost. Retrying…")
              : "";
  return (
    <section className="wk-screen">
      <div className="wk-title">
        <strong role="status">
          <MonitorPlay size={20} weight="duotone" />
          {info.phase === "sharing"
            ? t("正在共享主屏幕", "Sharing the main screen")
            : info.phase === "connecting"
              ? t("正在连接手机", "Connecting to a phone")
              : t("本机桌面", "This desktop")}
        </strong>
        {active ? (
          <button
            type="button"
            className="wk-danger wk-stop"
            onClick={() => void stop()}
          >
            <StopCircle size={18} weight="fill" />
            {t("停止共享", "Stop sharing")}
          </button>
        ) : (
          <span className="wk-badge">
            {info.online
              ? t("本机在线", "Online")
              : t("暂不可用", "Unavailable")}
          </span>
        )}
      </div>
      {warning && (
        <p role="status" className="wk-warning">
          {warning}
        </p>
      )}
      {active ? (
        <>
          <div className="wk-share-state">
            <strong>
              {info.guest ? (
                <>
                  {t("群成员 · ", "Group member · ")}
                  <bdi>{info.viewerName}</bdi>
                </>
              ) : (
                t("我的手机", "My phone")
              )}
            </strong>
            {info.guest && info.expires && (
              <span role="timer">
                {t("剩余 ", "Time left · ")}
                {remaining(info.expires)}
              </span>
            )}
          </div>
          {info.phase === "sharing" && (
            <p>
              {info.canTap
                ? info.guest
                  ? t(
                      "可点按前台应用中支持的按钮和链接。",
                      "Taps are available on supported buttons and links in the foreground app.",
                    )
                  : t(
                      "手机可在支持的普通窗口点击、移动鼠标、拖拽、滚动，并向空白文本框输入文字。",
                      "Use your phone to click, move, drag, scroll or type into an empty text box in a supported window.",
                    )
                : t(
                    "仅查看。点按需要单显示器，千机与目标应用都需以普通权限运行。",
                    "View only. Taps require one display and both apps running without administrator privileges.",
                  )}
            </p>
          )}
          <small>
            {info.guest
              ? t(
                  "最小化后仍会共享。点击「停止共享」将撤销这位成员的授权。对方退出查看后，仍可在有效期内重新连接。",
                  "Sharing stays on when minimized. Stop sharing to revoke access. A guest who disconnects can rejoin until access expires.",
                )
              : t(
                  "最小化后仍会共享。按 Esc 或在手机上返回即可结束。",
                  "Sharing continues when minimized. Press Esc or leave the desktop view on the phone to end it.",
                )}
          </small>
        </>
      ) : (
        <>
          <div className="wk-instruction">
            <DeviceMobile weight="duotone" size={22} />
            <div>
              <strong>{t("用我的手机查看", "View from my phone")}</strong>
              <small>
                {t(
                  "手机登录同一账号，点「查看桌面」并选择这台电脑，即可查看主屏幕。",
                  "Sign in to the same account on your phone. Open View desktop and choose this computer.",
                )}
              </small>
            </div>
          </div>
          <div className="wk-instruction">
            <Users weight="duotone" size={22} />
            <div>
              <strong>{t("邀请群成员", "Invite a group member")}</strong>
              <small>
                {t(
                  "在手机群聊中选择成员和访问时长，生成一次性 4 位授权码。只把码告诉选中的成员。",
                  "Choose a member and access duration in the group on your phone. Share the one-time 4-digit code only with that member.",
                )}
              </small>
            </div>
          </div>
          <small className="wk-aside">
            {t(
              "共享时屏幕边缘会亮起蓝光，按 Esc 即可结束。主屏幕上的其他窗口和通知可能可见，请先收起隐私内容。",
              "A blue outline indicates sharing. Press Esc to stop. Hide sensitive windows and notifications on your main screen first.",
            )}
          </small>
        </>
      )}
    </section>
  );
}
