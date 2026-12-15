import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeSlash } from "@phosphor-icons/react";
import { api } from "./api";
import { useLanguage, setLanguage } from "./i18n";
import { WindowBar } from "./WindowBar";
import { PasswordRecovery } from "./ProfilePanels";
import "./auth.css";

export function AuthScreen({ loading, onAuthenticated }: { loading: boolean; onAuthenticated: (notice?: string) => Promise<void> }) {
  const language = useLanguage();
  const t = (zh: string, en: string) => language === "en" ? en : zh;
  const [mode, setMode] = useState<"login" | "register" | "reset">("login");
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState("");
  const [invite, setInvite] = useState("");
  const [showInvite, setShowInvite] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState(0);
  useEffect(() => { if (!remaining) return; const timer=setTimeout(()=>setRemaining(value=>Math.max(0,value-1)),1000);return ()=>clearTimeout(timer); },[remaining]);
  async function sendCode(){await api("/auth/email/code","POST",{email});setRemaining(60);}
  function switchMode(next: typeof mode) { setMode(next); setVisible(false); setStep(0); setError(""); setPassword(""); setCode(""); setTicket(""); }
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (busy) return; setBusy(true); setError("");
    try {
      if (mode === "login") { await api("/login", "POST", { name: email, password }); setPassword(""); await onAuthenticated(); }
      else if (step === 0) { await sendCode(); setStep(1); }
      else if (step === 1) { const result = await api<{ registrationToken: string }>("/auth/register/verify", "POST", { email, code }); setTicket(result.registrationToken); setCode(""); setStep(2); }
      else {
        await api("/auth/register", "POST", { email, password, registrationToken: ticket, language });
        setPassword(""); setTicket("");
        let notice = "";
        if (invite) { try { await api("/invites/accept", "POST", { token: invite }); } catch { notice = t("账号已创建，邀请未能加入，可在会话中重试。", "Your account is ready. You can retry the invitation in conversations."); } }
        await onAuthenticated(notice);
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <main className="auth-shell">
    <WindowBar />
    <nav className="auth-navigation" aria-label={t("账号导航", "Account navigation")}>
      {import.meta.env.MODE === "android" && mode === "login" && <a href="/change-server">{t("服务器连接","Server")}</a>}
      {mode !== "login" && <button className="auth-back" disabled={busy} onClick={() => { if (mode === "register" && step > 0) { setStep(0); setCode(""); setVisible(false); setError(""); setPassword(""); setTicket(""); } else switchMode("login"); }} aria-label={t("返回", "Back")}><ArrowLeft size={22} /></button>}
      <select className="language-switch" aria-label="Language" value={language} onChange={e => setLanguage(e.target.value as "zh-CN" | "en")}><option value="zh-CN">简体中文</option><option value="en">English</option></select>
    </nav>
    <section className="auth-card glass" aria-busy={busy}>
      <img className="auth-brand" src="/brand-128.png?v=qianji" alt="" />
      <p className="auth-wordmark">{t("千机", "Qianji")}</p>
      {mode === "register" && <div className="auth-progress" aria-label={t("注册进度", "Registration progress")}>{[0,1,2].map(n => <span key={n} className={step >= n ? "active" : ""} />)}</div>}
      <h1>{loading ? t("正在连接…", "Connecting…") : mode === "reset" ? t("找回密码", "Reset password") : mode === "login" ? t("欢迎回来", "Welcome back") : step === 0 ? t("创建你的账号", "Create your account") : step === 1 ? t("验证你的邮箱", "Verify your email") : t("设置登录密码", "Choose a password")}</h1>
      <p className="auth-subtitle">{loading ? null : mode === "reset" ? t("验证注册邮箱后，就能设置新密码。", "Verify your email to set a new password.") : mode === "login" ? t("发消息给智能体，让已授权的电脑帮你处理任务。", "Message an agent to get things done on a computer you authorize.") : mode === "register" && step === 1 ? t(`输入发送至 ${email} 的六位验证码`, `Enter the six-digit code sent to ${email}`) : mode === "register" && step === 2 ? t("最后一步，设置 8–12 位密码即可开始。", "One last step. Choose an 8–12 character password.") : t("用邮箱开始，空间将自动为你准备好。", "Start with your email. Your space is ready when you are.")}</p>
      {!loading && (mode === "reset" ? <PasswordRecovery cancel={() => switchMode("login")} done={value => { setEmail(value); switchMode("login"); }} /> : <form onSubmit={submit}>
        {(mode === "login" || step === 0) && <label>{t("邮箱", "Email")}<input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} placeholder="you@example.com" disabled={busy} /></label>}
        {mode === "register" && step === 1 && <label>{t("邮箱验证码", "Email code")}<input className="auth-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g,""))} required autoFocus disabled={busy} placeholder="000000" /></label>}
        {(mode === "login" || step === 2) && <label>{t("密码", "Password")}<span className="auth-password"><input type={visible ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={e => setPassword(e.target.value)} required minLength={mode === "login" ? 1 : 8} maxLength={mode === "login" ? 128 : 12} placeholder={mode === "login" ? t("请输入密码", "Enter your password") : t("8–12 位字符", "8–12 characters")} disabled={busy} /><button type="button" aria-label={visible ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")} onClick={() => setVisible(!visible)}>{visible ? <EyeSlash size={20}/> : <Eye size={20}/>}</button></span></label>}
        {showInvite && mode === "register" && step === 0 && <label>{t("项目邀请码（选填）", "Project invitation (optional)")}<input value={invite} onChange={e=>setInvite(e.target.value)} autoComplete="off" maxLength={128}/></label>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary full auth-submit" disabled={busy}>{busy ? t("请稍候…", "Please wait…") : mode === "login" ? t("登录", "Sign in") : step === 0 ? t("获取验证码", "Send code") : step === 1 ? t("验证并继续", "Verify and continue") : t("创建账号并进入", "Create account")}<ArrowRight size={18}/></button>
        {mode === "register" && step===1 && <button className="auth-text" type="button" disabled={busy||remaining>0} onClick={async()=>{setBusy(true);setError("");try{await sendCode();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>{remaining>0?t(`${remaining} 秒后重新发送`, `Resend in ${remaining}s`):t("重新发送验证码", "Resend code")}</button>}
        {mode === "login" && <button type="button" className="auth-text" onClick={()=>switchMode("reset")}>{t("忘记密码？", "Forgot password?")}</button>}
        {mode === "register" && step === 0 && <button type="button" className="auth-text" onClick={()=>setShowInvite(!showInvite)}>{t("我有项目邀请码", "I have a project invitation")}</button>}
        {mode === "login" && <p className="auth-switch">{t("还没有账号？", "New here?")} <button type="button" onClick={()=>switchMode("register")}>{t("注册", "Create account")}</button></p>}
      </form>)}
    </section>
    <p className="auth-tagline">Qianji · {t("与你，一起完成", "Better together")}</p>
  </main>;
}
