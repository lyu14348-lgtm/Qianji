import nodemailer from "nodemailer";
import { reserveMailBudget } from "./mail-budget.mjs";
export function configuredMailer(env = process.env) {
  if (
    !env.TB_SMTP_HOST ||
    !env.TB_SMTP_FROM ||
    !env.TB_SMTP_USER ||
    !env.TB_SMTP_PASSWORD
  )
    return undefined;
  const port = Number(env.TB_SMTP_PORT || 465);
  const budget = env.TB_MAIL_BUDGET_FILE;
  if (
    env.TB_MODE === "server" &&
    env.TB_SMTP_HOST === "smtpdm.aliyun.com" &&
    !budget
  )
    throw new Error(
      "Aliyun SMTP requires an administrator-approved persistent free-mail budget",
    );
  if (![465, 587].includes(port) || /[\r\n]/.test(env.TB_SMTP_FROM))
    throw new Error("SMTP configuration is invalid");
  const transport = nodemailer.createTransport({
    host: env.TB_SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: true,
    auth: { user: env.TB_SMTP_USER, pass: env.TB_SMTP_PASSWORD },
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    maxRecipients: 1,
    connectionTimeout: 15000,
    socketTimeout: 20000,
  });
  // Creating a transport does not connect; only an explicit email action sends a message.
  return ({ to, subject, text }) => {
    // Reserve durably before SMTP. Ambiguous failures still consume a slot.
    // Missing/deleted budget state must never silently reset paid-service limits.
    if (budget) reserveMailBudget(budget);
    return transport.sendMail({ from: env.TB_SMTP_FROM, to, subject, text });
  };
}
