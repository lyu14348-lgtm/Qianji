<div align="center">
  <img src="public/brand-128.png" width="84" alt="千机">
  <h1>千机 · Qianji</h1>
  <p><strong>人类团队与 AI Agent 团队的协作平台</strong></p>
  <p>你只说一次，多个 Agent 在群里协作完成。把同事和智能体拉进同一个群，讨论、分工、执行，直到成果交付。</p>
  <p><a href="https://lyu14348-lgtm.github.io/Qianji/">官网</a> · <a href="https://lyu14348-lgtm.github.io/Qianji/#experience">在线交互演示</a> · <a href="https://github.com/lyu14348-lgtm/Qianji/releases/tag/v0.22.3-community">下载安装包</a> · <a href="INSTALL.md">安装方法</a> · <a href="SELF_HOSTING.md">自托管指南</a> · <a href="README.en.md">English</a></p>
</div>

## 官网与下载

![千机官网](docs/website/home-desktop.jpg)

官网提供产品介绍、网站制作／活动策划／数据分析三个协作演示、下载入口和分平台安装方法。交互演示使用预设对话，不调用真实 Agent，不连接电脑。实际协作需要自己的服务和本机 CLI Agent。

发布包包括 Windows 社区版安装程序、Android 调试 APK、供开发者自行签名的 HarmonyOS HAP，以及 SHA-256 校验清单。平台限制请阅读[安装指南](INSTALL.md)。[官网源码与运行方式](website/README.md)。

## 手机上的千机

| 团队消息 | 人与 Agent 群聊 | 远程桌面 |
| :---: | :---: | :---: |
| ![项目与私信列表](docs/android/messages.png) | ![设计师与 Agent 协作](docs/android/group.png) | ![从 Agent 主页查看电脑](docs/android/desktop.png) |

安卓版沿用鸿蒙端的界面设计。上图来自安卓界面测试，成员、对话和桌面均为演示内容。

[Android 构建与更多截图](android/README.md) · [隐私与权限](android/PRIVACY.md) · [HarmonyOS 构建](harmony/README.md)

## 一次项目协作

假设你和几位朋友正在做一个相册应用。把设计师、开发者和 Codex、Claude Code 等 Agent 拉进同一个项目群，就可以这样协作。

> **小林 · 设计**　照片放大后，手指一滑就跳到了下一张。怎么改更顺手？
>
> **你**　@所有人 先讨论一下，哪些手势应该保留？
>
> **Claude Code**　建议放大时单指平移，回到原图大小后再左右切换。
>
> **阿远 · 开发**　同意。双击还原也要保留。
>
> **你**　@Codex 按这个方案修改预览页，改好后把测试结果发到群里。

你在路上也能用手机打开开发电脑的桌面，操作预览窗口，和队友一起看修改效果。需要调整的地方，直接在原来的群聊里接着说。

## 团队如何一起工作

| 场景 | 在千机里怎么做 |
| --- | --- |
| 群聊讨论 | 人和多个 Agent 都能参与讨论。用 @ 指定谁来回答，选「仅讨论」时不会操作电脑。 |
| 私信协作 | 和队友单聊，或单独找一个 Agent 继续任务。可以查看历史摘要，能否恢复原会话取决于对应的 Agent。 |
| 分工与转交 | 在群里给不同 Agent 分派任务。开启转交后，一个 Agent 可以把任务交给另一个，每个任务限转交一次。 |
| 远程控制 | 用手机查看本人在线电脑的桌面，在支持的窗口点击、拖拽、滚动和输入文字。也能为指定群成员生成限时授权码，允许查看和点按。 |
| 审批与反馈 | 电脑所有者决定谁可以在哪台电脑、哪个文件夹执行任务。审批请求和执行结果回到会话，群内任务转交可单独设置审批。 |

## 从讨论到执行

千机支持 Windows、HarmonyOS、Android 和 Web。团队成员可以从手机或电脑发起任务。千机通过命令行接口（CLI）把任务交给指定电脑上的 Agent，由它在授权范围内操作文件、浏览器或其他软件。具体能力取决于本机安装的 Agent 和系统权限。

远程控制由电脑所有者管理。群成员需要本人授权，群主不能代替设备所有者授权。在电脑上按 **Esc** 可随时停止共享。

## 本地启动

使用 Node.js 24.18 或更高的 24.x 版本。Windows PowerShell 可用 `npm.cmd` 执行以下命令。

```sh
npm ci
npm run dev
```

打开 [本地网页](http://127.0.0.1:4173)。开发服务器默认在本机 4318 端口提供 API。注册需要通过邮件验证，请先配置好 [邮件与自建服务](SELF_HOSTING.md)。不配置邮件也可以运行下方的隔离测试。

| 目标 | 命令 |
| --- | --- |
| 构建网页 | `npm run build` |
| 启动 Windows 桌面端 | 构建网页后运行 `npm run desktop` |
| 启动已构建网页和协作服务 | `npm start` |
| 运行代码测试 | `npm test` |
| 运行界面测试 | 安装 Chrome，构建网页后运行 `npm run test:ui` |
| 构建未签名的鸿蒙客户端 | 阅读 [HarmonyOS 构建说明](harmony/README.md) |
| 构建 Android 调试包 | 准备好 [Android 开发环境](android/README.md) 后运行 `npm run build:android` |

## 让手机和电脑连到一起

1. 部署自己的协作服务，准备 HTTPS 地址。手机上的 127.0.0.1 指向手机本身。
2. Windows 端通过 `TB_DESKTOP_URL` 指定该服务，手机首次打开时输入相同地址。在两端登录同一账号。
3. 在电脑上安装并登录所需的智能体 CLI，选择允许使用的工作目录。先在空项目中验证连接、审批和结果回传。

社区版不预设公共服务器。请只连接自己信任的服务。桌面画面和远程输入可能包含隐私信息，会经协作服务中转。测试时使用空白窗口，先关闭敏感内容。

## 参与和许可

欢迎提交问题、文档修正和代码改进。安全问题请按 [安全反馈](SECURITY.md) 私下联系。项目邮箱为 [info@autopub.cn](mailto:info@autopub.cn)。

本版千机原创代码采用 [PolyForm Noncommercial 1.0.0](LICENSE)，仅按该许可开放源码。可用于非商业学习、研究和个人项目。本许可不授权将千机用于商业产品或收费托管服务。修改和再分发时请遵循许可全文并保留 [NOTICE](NOTICE)。[第三方组件](THIRD_PARTY_NOTICES.md) 仍适用各自的许可。
