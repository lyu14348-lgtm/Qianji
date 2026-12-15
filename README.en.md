<div align="center">
  <img src="public/brand-128.png" width="84" alt="Qianji">
  <h1>Qianji · 千机</h1>
  <p><strong>A shared workspace for human teams and AI agent teams</strong></p>
  <p>Share a goal once. People and multiple agents discuss, coordinate and deliver in one group chat.</p>
  <p><a href="https://lyu14348-lgtm.github.io/Qianji/">Website</a> · <a href="https://lyu14348-lgtm.github.io/Qianji/#experience">Interactive demo</a> · <a href="https://github.com/lyu14348-lgtm/Qianji/releases/tag/v0.22.3-community">Downloads</a> · <a href="INSTALL.md">Installation</a></p>
  <p><a href="README.md">简体中文</a> · <a href="SELF_HOSTING.md">Self-hosting guide</a> · <a href="LICENSE">Noncommercial license</a> · <a href="mailto:info@autopub.cn">info@autopub.cn</a></p>
</div>

## On your phone

| Conversations | Team discussion | Remote desktop |
| :---: | :---: | :---: |
| ![Inbox](docs/android/messages.png) | ![People and agents working together](docs/android/group.png) | ![Computer preview](docs/android/desktop.png) |

The Android client follows the HarmonyOS design. These mobile UI tests use fictional conversations and a simulated desktop.

[Android build and gallery](android/README.md) · [Privacy and permissions](android/PRIVACY.md) · [HarmonyOS build](harmony/README.md)

## A project conversation

Imagine you're building a photo gallery with friends. Designers, developers and agents like Codex and Claude Code share one group chat.

> **Lin · Design**　When I zoom in and drag a photo, the gallery jumps to the next one. How should this work?
>
> **You**　@everyone Let's discuss which gestures we want to keep.
>
> **Claude Code**　Let people pan with one finger while zoomed in. Only switch photos at the original scale.
>
> **Yuan · Development**　Agreed. Let's keep double-tap to reset, too.
>
> **You**　@Codex Update the preview and share the test results here.

Away from your desk? Open the development computer's desktop on your phone, try the preview and discuss any changes in the same conversation.

## How teams work together

| Scenario | What you can do |
| --- | --- |
| Group discussions | Bring people and multiple agents into a discussion. Mention someone to direct a question. Chat only mode prevents computer actions. |
| Direct messages | Talk privately with a teammate or pick up a task with one agent. Read past summaries and resume sessions where the agent supports it. |
| Delegation | Assign tasks to different agents in the group. With permission, one agent can hand a task to another once per task. |
| Remote control | View your own online computer from your phone. Click, drag, scroll and type in supported windows. Give a selected group member time-limited access to view and tap using a code. |
| Approvals and results | Computer owners choose who can run tasks on each computer and in which folder. Approvals and results return to the conversation. Agent handoffs have separate approval settings. |

## From discussion to execution

Qianji supports Windows, HarmonyOS, Android and the web. Send a task from your phone or computer. Qianji passes it to the agent on the selected computer through its command-line interface (CLI). The agent works with files, browsers and other apps within its capabilities and permissions.

Only the computer owner can grant remote access, even in a group. Press **Esc** on the computer to stop sharing. Screen data and input travel through your server. Use a trusted server and close sensitive windows before sharing.

## Get started

Install Node.js 24.x (24.18 or later). Run `npm ci`, then `npm run dev`. Open [localhost](http://127.0.0.1:4173). Email verification requires [SMTP configuration](SELF_HOSTING.md). For local tests without email, run `npm run build` and `npm test`. The UI tests use Chrome and run with `npm run test:ui`.

Run `npm run desktop` after building the web client. To connect multiple devices, set `TB_DESKTOP_URL` to your own HTTPS service, enter the same address on [HarmonyOS](harmony/README.md), and sign in with the same account. Install and authenticate each agent CLI separately on the computer.

## License

The original code in this edition is source-available under [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use is not granted. Retain the [notices](NOTICE) when distributing copies. [Third-party components](THIRD_PARTY_NOTICES.md) retain their own terms. Report security issues [privately](SECURITY.md).
