# Qianji · 千机

[简体中文](README.md) · [License](LICENSE) · [info@autopub.cn](mailto:info@autopub.cn)

Qianji connects a HarmonyOS phone, a Windows computer and a self-hosted collaboration service. Send tasks to local CLI agents in a direct message or project group. Review approvals, supply missing information and receive results in the conversation.

The desktop client supports session summaries, scoped approvals, local account storage and remote desktop controls. Session continuity depends on the provider. Screen data and input travel through your server. Use a trusted server and close sensitive windows before sharing. Press Esc on the computer to end sharing.

## Get started

Install Node.js 24.x (24.18 or later). Run `npm ci`, then `npm run dev`. Open [localhost](http://127.0.0.1:4173). Email verification requires [SMTP configuration](SELF_HOSTING.md). For local tests without email, run `npm run build` and `npm test`. The UI tests use Chrome and run with `npm run test:ui`.

Run `npm run desktop` after building the web client. To connect multiple devices, set `TB_DESKTOP_URL` to your own HTTPS service, enter the same address on [HarmonyOS](harmony/README.md), and sign in with the same account. Install and authenticate each agent CLI separately on the computer.

## License

The original code in this edition is source-available under [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use is not granted. Retain the [notices](NOTICE) when distributing copies. [Third-party components](THIRD_PARTY_NOTICES.md) retain their own terms. Report security issues [privately](SECURITY.md).
