# 未定义

独立原生客户端，包名 `dev.weidingyi.workbench`。最低 Android 9，目标和编译平台均为 API 35。扫码使用 CameraX 和 ZXing Core，离线解码，配对验证需要网络。

## 构建

在本目录使用 JDK 17、Android SDK Platform 35 和 Build Tools 34.0.0。设置 ANDROID_HOME 或通过 IDE 选择 SDK。运行以下命令。

```sh
./gradlew testDebugUnitTest assembleDebug assembleRelease
```

Gradle Wrapper 已包含在工程中。APK 在 app/build/outputs/apk 的 debug 与 release 子目录。公开仓库应保留顶层 .github 及 android 两个目录。

## 签名与发布

推送 main、推送 v 开头的标签或手动运行工作流可产出两份已签名 APK。标签构建将两份 APK 发布到对应 Release。工作流需要仓库允许 contents 写入。发布前建议配置以下仓库 Secrets。

|Secret|用途|
|---|---|
|ANDROID_KEYSTORE_BASE64|固定签名库文件的 Base64 编码|
|ANDROID_STORE_PASSWORD|签名库密码|
|ANDROID_KEY_ALIAS|签名别名|
|ANDROID_KEY_PASSWORD|私钥密码|

本机使用环境变量 SIGNING_FILE、STORE_PASSWORD、KEY_ALIAS、KEY_PASSWORD。缺少 SIGNING_FILE 时，Release 使用构建机自动生成的调试密钥，仍为非调试构建。临时密钥不保证跨构建一致，不能用于持续覆盖升级。请妥善保管固定签名库。versionCode 使用工作流运行序号，versionName 取 v 标签去除首字母后的值，其他构建默认 1.0.0。

## 连接与安全

- 扫码或手动输入主地址、可选备用地址及配对码。首次扫码优先 LAN，后续优先上次成功地址。外网要求 HTTPS。HTTP 仅限私网 IPv4、回环和 .local 主机，明文网络会暴露令牌、屏幕及输入，请只在可信网络使用。
- 先使用 Bearer 验证 health。若未认证，按 JSON 字段 token 登录并使用响应 token 再验。认证成功才将配对数据使用 Android Keystore 的 AES-GCM 密钥加密保存。主题与线路序号使用 SharedPreferences。
- GET 发生传输或服务器错误会尝试备用地址。写操作在发出请求头之前遇到连接错误可切换地址。已开始发送时不会跨地址重放。此时应在电脑核对结果后再决定是否重试。
- 全自动托管为默认模式。待办派发直接创建自动任务。终端执行与锁屏均需单独确认。只连接自己有权管理的电脑。
- WebView 只接受同源入口，首次导航携带鉴权头，后续资源和 WebSocket 依赖 Hub 代理签发的会话 Cookie。应用不将令牌放进 URL。外部远控需另行安装。
- Android 13 及以上需授权通知。Android 15 对 dataSync 前台服务施加后台累计运行时限，超时后停止。系统或厂商省电策略也可能中断服务，重新配对后请重新开启通知。

## Hub 联调

接口清单未指定的细节采用以下约定。登录请求和返回字段为 token。待办、便签和剪贴板使用 text，待办完成字段为 done，单条修改及删除使用集合路径后追加编码后的条目 ID。DeskBox 使用 path 或 rootPath 加 subpath 生成工作目录。SSE 可用 event 名或 JSON type，任务记录可放在 job 中。需与实际电脑端核对这些约定。

建议依次验证扫码与手动配对、切换 Wi-Fi 与移动网络、横竖屏点击四角、中文输入、双向剪贴板、任务通知冷启动跳转、WebView 代理 Cookie 与外部应用唤起。MockWebServer 测试覆盖 HTTP 与 SSE 协议，真机联调仍需实际设备和 Hub。
