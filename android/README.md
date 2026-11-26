# World Map — 安卓壳（WebView）

把已部署的站点包成一个可安装的 App。原生侧补齐浏览器做不到的能力：定位授权、一键唤起高德导航、下载、返回键、服务器地址设置。

**不含地图逻辑**：页面、API、数据都在服务端，App 只负责加载与桥接。

## 构建

需要 JDK 17+ 与 Android SDK（build-tools 34、platforms/android-34）。不需要 Gradle / Android Studio。

```powershell
# 默认不写死服务器地址（首次启动弹设置页）
.\build.ps1

# 把线上地址写死，装完直接进图
.\build.ps1 -Url https://map.example.com -Version 1.0.0 -VersionCode 1
```

产物：`../dist/android/world-map-<version>-release.apk`

构建链：`aapt2 compile/link → javac → d8 → 合并 classes.dex → zipalign -p 4 → apksigner(v1+v2+v3)`。

## 签名

首次构建会自动生成 `keystore/world-map-release.jks` 与随机口令 `keystore/keystore.pass`（两者都在 `.gitignore` 里）。
**请备份这两个文件**：换签名意味着用户必须卸载重装，且旧版无法覆盖升级。

后续构建会自动复用手册里的口令；需要显式指定时：

```powershell
.\build.ps1 -KsPass 'your-store-password'
```

## 参数

| 参数 | 说明 |
|---|---|
| `-Url` | 写死默认服务器地址（留空则首启要求填写） |
| `-Version` / `-VersionCode` | 版本号（versionCode 必须递增才能覆盖安装） |
| `-OutDir` | 产物目录，默认 `../dist/android` |
| `-Sdk` | Android SDK 路径，默认 `C:\Android\sdk` |
| `-KsPass` | 签名口令；缺省读 `keystore/keystore.pass` |

## 已实现的桥接

- 定位权限（`onGeolocationPermissionsShowPrompt` + 运行时申请）
- `amapuri://` / `androidamap://` 拉起高德导航，未安装回退网页版
- `tel:` / `mailto:` / Apple 地图链接交给系统
- 下载走 DownloadManager（带 Cookie）
- `<input type=file>` 文件选择（收藏 JSON 导入）
- 返回键：先退历史，到根再弹「改地址 / 退出」
- 关闭 WebView 强制深色（`FORCE_DARK_OFF`），避免地图被反转成灰白
