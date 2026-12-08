# 烬火纪元 · 安卓版

《烬火纪元》安卓外壳工程：把 `renderer/legend` 下的纯静态游戏原样跑在 WebView 里，
和桌面端是**同一份代码、同一套数值**，只是多了触屏操作与竖屏 / 横屏自适应布局。

- 游戏本体完全离线：`MainActivity` 用 `shouldInterceptRequest` 提供虚拟主机
  `https://legend.app/`，只有这个主机的请求才从 `assets` 读取，其余一律返回 403。
  页面 CSP 的 `connect-src 'none'` 照旧生效，所以游戏页面拿不到任何网络能力。
  之所以不用 `file://`，是因为页面 CSP 的 `script-src 'self'` 和 `localStorage` 存档都依赖正常 origin。
- 联网只服务于自动更新：`INTERNET` 与 `REQUEST_INSTALL_PACKAGES` 两个权限只被 `Updater.java` 使用
  （拉更新清单、下载安装包、调起系统安装器），`usesCleartextTraffic="false"`，更新通道只走 https。
- 唯一的第三方依赖是 `androidx.core`（只为了 `FileProvider`，Android 7+ 不允许用 `file://` 传安装包），
  不用 AppCompat / Material，界面仍是零依赖的原生控件。

## 自动更新

启动约 4 秒后静默检查一次；游戏「设置 → 版本」里也可以手动点「检查更新」。

更新通道是仓库里的一份清单 `android/latest.json`，发布时同时放在两个地址，任意一个能通就能完成检查
（国内直连 GitHub 时常只有一个可用）：

1. `https://github.com/yourserbe/buddy-desktop-pet/releases/download/android-latest/android-latest.json`
2. `https://raw.githubusercontent.com/yourserbe/buddy-desktop-pet/main/android/latest.json`

清单字段：

```json
{
  "versionCode": 2,
  "versionName": "1.1.0",
  "apkName": "JinHuoJiYuan-1.1.0-release.apk",
  "apkUrl": "https://github.com/.../releases/download/android-latest/JinHuoJiYuan-1.1.0-release.apk",
  "sha256": "<安装包 SHA-256>",
  "size": 1378200,
  "notes": ["更新说明…"]
}
```

流程与安全约束：

- 只有 `versionCode` 比本机大才算新版本；清单缺 `sha256`、`apkUrl` 不是 https、体积异常都直接拒绝。
- 下载完成后必须 SHA-256 与清单一致才交给系统安装器；哈希对不上就丢弃。
- 覆盖安装由系统校验签名：必须与已装版本同一个 keystore（见下文「签名」），签名不一致系统会拒绝。
- 首次安装需要用户允许「安装未知来源应用」：被拦下时应用会提示去系统设置里打开，回到游戏后自动续装。
- 可以「忽略此版本」，之后自动检查不再为该版本弹窗（手动检查仍会看到）。
- 更新只换安装包，不动存档；`cache/updates/` 里旧版本的安装包会在启动时清掉。

### 发布新版本

```bash
# 1. 改 android/app/build.gradle 里的 versionCode / versionName（versionCode 必须递增）
# 2. 构建并复制到 dist-android/
./gradlew :app:assembleRelease
cp app/build/outputs/apk/release/app-release.apk ../dist-android/JinHuoJiYuan-<版本>-release.apk

# 3. 生成 android/latest.json（提交进仓库）
python ../scripts/publish-android.py --apk ../dist-android/JinHuoJiYuan-<版本>-release.apk \
  --manifest-only --note "更新说明一" --note "更新说明二"

# 4. 提交并推送 main 后，上传到 GitHub Releases 的 android-latest 通道
python ../scripts/publish-android.py --apk ../dist-android/JinHuoJiYuan-<版本>-release.apk \
  --note "更新说明一" --note "更新说明二"
```

`scripts/publish-android.py` 会创建或复用 tag `android-latest` 的 Release，替换同名附件后上传 APK 与清单，
最后回读两个清单地址校验，并确认桌面端的 `/releases/latest` 仍指向正式版。
**`android-latest` 必须保持 pre-release**：GitHub 的 `/releases/latest` 只返回正式版，
一旦安卓通道变成正式版，桌面端 `electron-updater` 读取的 `latest.yml` 就会失效。

`test/legend.test.js` 里有断言保证 `android/latest.json` 的 `versionCode` / `versionName` 与 `build.gradle` 一致，
忘了同步时单测会直接失败。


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
   ├─ java/com/buddy/legend/Updater.java   # 自动更新：清单 / 下载 / SHA-256 / 安装
   ├─ assets/legend/       # 游戏资源副本（= renderer/legend，由脚本/Gradle 任务生成）
   ├─ latest.json          # 更新清单（发布脚本生成，随 main 提交）
   └─ res/                 # 应用名、主题、自适应图标、FileProvider 路径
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

构建好的安装包另存了一份在仓库根的 `dist-android/`（`JinHuoJiYuan-1.1.0-release.apk` / `-debug.apk`），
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
- 「设置 → 版本」显示当前版本，可手动「检查更新」。

## 存档

存档写在应用私有目录的 WebView `localStorage`（key `buddy.legend.save.v1`）里：

- **游戏不联网、不上传**：只有更新通道（清单与安装包下载）会访问 GitHub，存档不会离开本机。
- **卸载应用或清除应用数据会清空存档**（自动更新属于覆盖安装，不受影响）。
- 想备份 / 迁移：在游戏「设置 → 导出存档」复制文本，在另一台设备「导入存档」粘贴即可。
