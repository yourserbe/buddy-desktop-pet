# 烬火纪元 · 安卓版

《烬火纪元》安卓外壳工程：把 `renderer/legend` 下的纯静态游戏原样跑在 WebView 里，
和桌面端是**同一份代码、同一套数值**，只是多了触屏操作与竖屏 / 横屏自适应布局。

- 完全离线：`AndroidManifest.xml` **不申请 `INTERNET` 权限**，`usesCleartextTraffic="false"`。
- 不联网也能拿到正常 origin：`MainActivity` 用 `shouldInterceptRequest` 提供虚拟主机
  `https://legend.app/`，只有这个主机的请求才从 `assets` 读取，其余一律返回 403。
  之所以不用 `file://`，是因为页面 CSP 的 `script-src 'self'` 和 `localStorage` 存档都依赖正常 origin。
- 没有任何第三方依赖（不用 AppCompat / AndroidX），APK 只有几百 KB。

## 目录结构

```
android/
├─ settings.gradle            # 仓库与模块声明
├─ build.gradle               # 根构建脚本（AGP 8.5.2）
├─ gradle.properties
├─ gradlew / gradlew.bat      # Gradle Wrapper（8.7），无需本机装 Gradle
├─ gradle/wrapper/
├─ local.properties           # 本机 SDK 路径（已忽略，换机器时改这里）
├─ keystore.properties        # 正式签名口令（已忽略，见下文「签名」）
└─ app/
   ├─ build.gradle            # minSdk 26 / targetSdk 34；构建前自动同步 assets
   └─ src/main/
      ├─ AndroidManifest.xml
      ├─ java/com/buddy/legend/MainActivity.java
      ├─ assets/legend/       # 游戏资源副本（= renderer/legend，由脚本/Gradle 任务生成）
      └─ res/                 # 应用名、主题、自适应图标
```

## 构建 APK

需要 JDK 17 和 Android SDK（API 34 + build-tools 34.0.0）。工程自带 Gradle Wrapper，不用另装 Gradle。

**方式一：Android Studio**

1. `File → Open`，选择本目录 `android/`。
2. 首次打开会提示安装 Android SDK，按向导装好即可。
3. `Build → Build Bundle(s) / APK(s) → Build APK(s)`。

**方式二：命令行**

```bash
cd android
./gradlew assembleDebug      # Windows 用 gradlew.bat
./gradlew assembleRelease
```

产物路径：

| 构建 | 产物 |
| --- | --- |
| debug | `app/build/outputs/apk/debug/app-debug.apk` |
| release | `app/build/outputs/apk/release/app-release.apk` |

构建好的安装包另存了一份在仓库根的 `dist-android/`（`JinHuoJiYuan-1.0.0-release.apk` / `-debug.apk`），
直接传到手机上点安装即可（需要在系统里允许「安装未知来源应用」）。

### SDK 路径

`local.properties` 里的 `sdk.dir` 指向本机 SDK；换机器时改这一行，或删掉文件让 Android Studio 自动生成。
命令行也可以用环境变量 `ANDROID_HOME` 指定。

## 签名

- `debug` 包用 Android 自动生成的调试证书，直接可装，但**不能覆盖安装正式版、不能上架**。
- `release` 包读取 `android/keystore.properties`（含口令，已被 `.gitignore` 忽略）：

  ```properties
  storeFile=C:/path/to/legend-release.jks
  storePassword=...
  keyAlias=legend
  keyPassword=...
  ```

  有这个文件就用它做正式签名；**没有则自动退回 debug 签名**，`assembleRelease` 依然能出可安装的包。
- 正式签名要留着：`legend-release.jks` + 口令丢了就再也无法给这个应用发布更新（覆盖安装会报签名不一致）。
  换机器时把 jks 和 `keystore.properties` 一起拷过去。
- 自己生成一个新的 keystore：

  ```bash
  keytool -genkeypair -v -keystore legend-release.jks -keyalg RSA -keysize 2048 \
    -validity 10000 -alias legend
  ```

## 资源同步

`app/src/main/assets/legend` 是 `renderer/legend` 的副本，构建时由 Gradle 任务
`syncLegendAssets` 自动覆盖（只要仓库里有 `renderer/legend`）。改了游戏代码后也可以手动刷新：

```bash
node scripts/sync-android-assets.js          # 同步
node scripts/sync-android-assets.js --check  # 只校验，副本漂移时返回非 0
```

`test/legend.test.js` 里有一条断言会校验副本与源目录一致，忘记同步时单测会直接失败。

## 操作方式

- 点地面移动、点怪物锁定、点 NPC 交互（统一走 `pointerdown`，鼠标和触摸同一套逻辑）。
- 底部技能图标点击施放；点药水使用；点「挂机」开关自动战斗。
- 竖屏与横屏各有一套布局（`@media (max-width: 820px)` / `@media (max-height: 480px)`），
  菜单在窄屏 / 矮屏会变成底部横向滚动条。
- 系统返回键：先关闭游戏里打开的面板，没有面板时退出应用。
- 「设置 → 画面 → 视野范围」可切换 标准 / 广角（默认）/ 超广 三档，镜头越远同一屏看到的地图越多。

## 存档

存档写在应用私有目录的 WebView `localStorage`（key `buddy.legend.save.v1`）里：

- **不联网、不上传**，应用没有网络权限。
- **卸载应用或清除应用数据会清空存档**。
- 想备份 / 迁移：在游戏「设置 → 导出存档」复制文本，在另一台设备「导入存档」粘贴即可。
