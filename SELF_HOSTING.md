# 自建千机协作服务

网页和手机都连接你配置的协作服务。Windows 版可独立运行，也可以连接同一台服务器。请先用空项目和测试邮箱验证，再连接真实工作目录。

## 开发环境

安装 Node.js 24.x（至少 24.18），进入项目目录执行 `npm ci`。网页开发时用 `npm run dev`，构建后可用 `npm run build` 和 `npm start` 运行整套服务。本地开发使用 4173 和 4318 端口，默认数据目录为 `data/`。桌面版内置服务使用自己的数据目录。

实际注册和密码重置需要自备 SMTP 服务。运行前在进程环境中配置 `TB_SMTP_HOST`、`TB_SMTP_PORT`、`TB_SMTP_FROM`、`TB_SMTP_USER` 和 `TB_SMTP_PASSWORD`。端口可用 465 或 587。使用阿里云邮件推送的服务模式还要配置 `TB_MAIL_BUDGET_FILE`，详见 [邮件预算工具](scripts/mail-budget.mjs)。请将配置放在仓库外，凭据不要写进客户端。

## 多设备连接

在独立服务器上构建网页，将支持 HTTPS 的反向代理指向本机 4318 端口，保留请求的原始域名和协议。以下为示例配置，需自行替换域名与绝对路径。

```ini
TB_MODE=server
TB_BIND_HOST=127.0.0.1
TB_PORT=4318
TB_PUBLIC_ORIGIN=https://qianji.example.org
TB_DATA_DIR=/var/lib/qianji
TB_SETUP_TOKEN_FILE=/etc/qianji/setup-token
```

- 按前一节填写邮件配置。为服务账号准备独立可写的数据目录，初始化口令文件仅允许该账号读取。
- 可用 `node scripts/server-config.mjs --directory /absolute/private/directory --domain qianji.example.org` 在仓库外生成配置样例和一次性初始化口令。检查生成的路径、用户和域名是否符合环境。工具不会代为启用系统服务。
- 加载配置后执行 `node scripts/server-preflight.mjs`，检查通过后再用相同配置启动 `node server/index.mjs`。验证 `/api/health`，用首个账号完成初始化。
- Windows 端在 PowerShell 设置 `$env:TB_DESKTOP_URL='https://qianji.example.org'` 后运行 `npm.cmd run desktop`。鸿蒙客户端填写相同的 HTTPS 根地址，无需追加 `/api`。
- 用同一服务和账号登录两端。电脑需要保持在线，并单独安装、登录相应智能体。没有授权工作目录时，部分任务只能讨论。
- 推送、自动审批和远程桌面按需启用。首次试用时检查授权范围，不要在真实密码框、管理工具或含敏感信息的页面测试。

## English quick reference

Use a trusted HTTPS reverse proxy with a loopback listener. Configure the environment above and supply SMTP settings privately. Keep setup tokens, mail credentials, databases and backups outside the repository. Use the same HTTPS origin on both devices. Test with an empty project and review directory permissions before connecting local agents.
