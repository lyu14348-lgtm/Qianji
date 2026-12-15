# 安装千机社区版

[官网](https://lyu14348-lgtm.github.io/Qianji/) · [在线交互演示](https://lyu14348-lgtm.github.io/Qianji/#experience) · [安装包](https://github.com/lyu14348-lgtm/Qianji/releases/tag/v0.22.3-community)

千机是人与多个 Agent 的群聊协作平台。你在群里沟通目标，成员和智能体共同讨论、分工、执行，并把结果交回会话。电脑端执行由本机已安装的 CLI Agent 完成，能力与审批行为取决于对应 Agent 和系统权限。

当前社区版每个任务最多转交一次。官网的多 Agent 接力对话用于解释协作方式；复杂工作需结合项目群内的多个任务安排，不能据此理解为无限自动接力。

官网的在线体验使用虚构成员与预设回复演示协作过程，不连接真实电脑、不调用 Agent、不保存输入。实际使用需要先准备自己的协作服务。

## Windows

下载发布页的 `Qianji-Community-Setup-0.22.3.exe`，核对 `SHA256SUMS.txt` 后运行安装向导。支持 Windows 10/11 x64，安装到当前用户目录。此社区测试包没有代码签名。先保存工作并退出已有客户端再升级。安装不会自动接入维护者的私人测试环境。

## Android

下载 `Qianji-Android-0.22.3-debug.apk`，在 Android 9 或更高版本允许当前下载来源安装应用，再打开 APK。此包是调试测试版，尚未接入 Android 后台系统推送，未声明通过物理安卓手机全流程测试。升级请使用同一签名。[完整说明与演示截图](android/README.md)。

## HarmonyOS

下载 `Qianji-HarmonyOS-0.22.3-unsigned.hap`。此包未签名，不能直接点开安装。开发者需要在 DevEco Studio 中使用自己的身份和设备调试描述文件进行签名，然后部署到设备。[构建与签名说明](harmony/README.md)。普通用户使用维护者另行提供的华为邀请测试渠道，此 GitHub 发布不修改现有华为审核版本。

## 连接协作服务

1. 按[自托管说明](SELF_HOSTING.md)部署服务，准备 HTTPS 域名、持久化存储和验证邮件服务。
2. 在 Windows 客户端和手机上填写相同服务地址，登录同一账号。
3. 在执行电脑上安装并登录所需 CLI Agent，设置执行目录和审批范围。
4. 创建项目群，邀请团队成员和智能体。先在空项目验证一条完整的任务流程。

`127.0.0.1` 在手机上指向手机自身。手机和电脑协作需要双方都能访问的服务地址。

## 检查文件

在 PowerShell 用 `Get-FileHash .\Qianji-Community-Setup-0.22.3.exe -Algorithm SHA256` 计算哈希，与发布页的 `SHA256SUMS.txt` 比对。APK、HAP 同样可验证。

## 隐私与许可

桌面画面和远程输入经所连接的服务中转，请只连接可信服务。群成员远程访问需要电脑所有者授权，按电脑 Esc 可停止共享。账号保险箱保存在电脑本地。[Android 隐私说明](android/PRIVACY.md)。

原创代码按 [PolyForm Noncommercial 1.0.0](LICENSE) 提供。[联系邮箱 info@autopub.cn](mailto:info@autopub.cn)。
