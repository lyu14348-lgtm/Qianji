# 第三方依赖与标识 · Third-party notices

依赖版本及完整性摘要见 [package-lock.json](package-lock.json)。第三方组件各自沿用原许可。再分发构建产物时，请附带对应版本要求的许可和声明。

| 组件 | 当前来源与许可 |
| --- | --- |
| React / React DOM | react.dev / MIT |
| Phosphor React图标 | github.com/phosphor-icons/react / MIT |
| Vite | vite.dev / MIT |
| TypeScript | typescriptlang.org / Apache-2.0 |
| TypeScript AST工具 | TypeScript5.9.3别名，仅用于界面文案提取与改写；编译仍使用锁定的TypeScript7 / Apache-2.0 |
| Nodemailer10.6.5 | nodemailer.com / MIT-0；仅显式验证码请求才发送SMTP邮件，代码测试使用模拟邮件函数 |
| Playwright | playwright.dev / Apache-2.0 |
| Node.js / 内置SQLite | nodejs.org，Node及内置依赖按其发行许可；当前使用本机运行时，未重分发 |
| Electron 45.6.2 / Chromium / 内置Node | electronjs.org / MIT及其内置依赖许可；Windows预览包保留发行根目录LICENSE、LICENSES.chromium.html等原始许可，千机社区版的许可文件位于 resources/app/LICENSE |
| Electron Packager | github.com/electron/packager / BSD-2-Clause；仅构建使用，未作为应用运行依赖分发 |
| qrcode 1.5.4 | github.com/soldair/node-qrcode / MIT；用于 PC 好友码图片生成，许可证随源码 public/licenses/qrcode.txt 保留 |
| dijkstrajs 1.0.3 | github.com/andrewhayward/dijkstra / MIT；qrcode 的浏览器依赖，许可证随源码 public/licenses/dijkstrajs.txt 保留 |

## 智能体与品牌

本仓库使用自制字母图标。Codex、Antigravity、Qoder 等名称仅用于说明兼容性，相关商标属于各自权利人。项目不附带第三方智能体本体、登录凭据或付费额度。

Provider names identify integrations. Their trademarks belong to their respective owners. The original letter avatars do not imply affiliation or endorsement.
