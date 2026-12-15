# 千机 · Android

[返回首页](../README.md) · [隐私与权限](PRIVACY.md) · [自建协作服务](../SELF_HOSTING.md)

安卓版沿用鸿蒙端的消息、通知、我三个入口。私信或群聊中点开 Agent 头像，可以切换会话、记忆、电脑、密码。历史摘要在记忆里，账号密码仍由电脑端管理。

| 消息 | 项目群 | 深色外观 |
| --- | --- | --- |
| ![消息列表](../docs/android/messages.png) | ![项目群聊](../docs/android/group.png) | ![深色主题](../docs/android/dark.png) |

| Agent 主页 | 协作与审批 | 电脑预览 |
| --- | --- | --- |
| ![会话](../docs/android/agent.png) | ![操作授权范围](../docs/android/approvals.png) | ![远程桌面](../docs/android/desktop.png) |

以上截图由 Android 构建中的界面在移动视口渲染。演示服务只使用虚构成员、会话与绘制的相册预览。截图不包含实际电脑画面。

## 如何构建

准备 Node.js 24.18 或更高的 24.x、JDK 17 或 21、Gradle 9.1.0、Android SDK Platform 36 和 Build Tools 36.0.0。设置 JAVA_HOME 和 ANDROID_HOME，将 gradle 加入 PATH。在仓库根目录运行以下命令。

```sh
npm ci
npm run build:android
```

安装包生成在 `android/app/build/outputs/apk/debug/app-debug.apk`。这是本地调试包。可在 Android 9 及以上设备测试，请更新 Android System WebView。若使用 Android Studio，先在根目录执行 `npm run build:android-ui`，再打开 android 目录。每次修改界面或鸿蒙资源后需要重新生成界面。发行包由维护者自行签名，密钥请放在仓库外。

## 连接与操作

1. 手机端填写自己的 HTTPS 协作服务根地址，电脑端连接同一个服务。社区版不预设服务器。调试包另允许通过 adb reverse 在模拟器中访问 HTTP 回环地址 127.0.0.1。
2. 登录同一个账号，在电脑上接入 Agent 并设置允许执行的目录。在手机上加入项目群，或发起私信。
3. 点 Agent 头像，再点「电脑」。只有一台在线电脑时直接预览，多台时先选设备。轻点预览进入控制，按系统返回回到预览，再返回结束共享。
4. 在支持的窗口中轻点点击，单指滑动移动鼠标，按住再滑动拖拽，双指上下滑动滚动，双指捏合缩放。放大后单指平移画面。电脑确认普通空白输入框可编辑后可用手机输入法输入，单次最多 160 个字符。
5. 在群中选择成员和时长，生成四位一次性授权码。只把授权码给该成员，退出自己的预览后对方可连接。访客只能在授权时间内查看和点按。电脑端可按 Esc 停止共享。

## 界面复用与测试

Android Activity 管理地址校验、系统返回、文件选择和窗口边距。APK 内置本地界面，复用现有客户端的会话、审批和账号逻辑。Android 专用组件位于 [src/android](../src/android)，按鸿蒙 [Index.ets](../harmony/entry/src/main/ets/pages/Index.ets) 和 [AgentProfile.ets](../harmony/entry/src/main/ets/components/AgentProfile.ets) 适配。构建直接读取鸿蒙 [ThemePalette.ets](../harmony/entry/src/main/ets/lib/ThemePalette.ets) 的六套明暗配色及头像、导航和输入栏图标。ArkUI 组件本身不在 Android 运行。未接入 Android 后台系统推送，通知在应用内查看。

构建界面后，安装 Chrome 并从根目录运行 `npm run test:android`。第一组测试使用独立的千机服务和临时数据库，验证登录、设备登记、群聊发送与消息持久化。第二组使用本地模拟服务，检查群聊、会话、记忆、权限、预览与接管、输入回传、返回和后台停止共享，并重新生成上方截图。测试数据与截图不打进 APK。
