# 千机 · HarmonyOS

原生 ArkTS 客户端。开发构建需使用匹配的 HarmonyOS SDK，当前工程使用 API 26。Windows 下设置 `TB_HARMONY_TOOLS` 指向 Huawei command-line tools 根目录，在项目根目录运行 `npm run build:harmony`。也可在 DevEco Studio 打开本目录。

- 仓库提供示例包名 `org.example.qianji`。使用自己的应用身份时，同步修改 [app.json5](AppScope/app.json5) 和 [通知路由](entry/src/main/ets/lib/PhoneNotifications.ets)。
- 初次启动时填写自己的 [协作服务](../SELF_HOSTING.md) 地址。要登录同一账号，手机与电脑必须指向同一台服务。
- 推送需要在你自己的应用项目里开通。按该项目配置在 [module.json5](entry/src/main/module.json5) 的 module.metadata 中填入你自己的 client_id，并在服务器配置对应的推送服务。请勿把服务私钥写入客户端。
- 构建脚本生成未签名的 HAP。真机安装请在本地使用自己的签名身份，提交代码时排除签名资料和生成目录。

Set `TB_HARMONY_TOOLS` and run `npm run build:harmony` from the repository root on Windows. Use your own application ID, bundle name, signing profile and push configuration. Connect to the same trusted HTTPS server as the desktop client.
