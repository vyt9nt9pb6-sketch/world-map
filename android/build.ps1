# World Map 安卓包构建（不需要 Gradle / Android Studio，直接用 SDK build-tools）
# 用法：
#   .\build.ps1                                   # 默认服务器地址
#   .\build.ps1 -Url https://map.example.com      # 写死默认服务器
param(
  [string]$Url = '',
  [string]$Version = '1.0.0',
  [string]$VersionCode = '1',
  [string]$OutDir = '',
  [string]$Sdk = 'C:\Android\sdk',
  [string]$KsPass = ''
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $root '..\dist\android' }
$bt  = Join-Path $Sdk 'build-tools\34.0.0'
$jar = Join-Path $Sdk 'platforms\android-34\android.jar'
foreach ($p in @($bt, $jar)) { if (-not (Test-Path $p)) { throw "缺少 Android SDK 组件：$p" } }

$build = Join-Path $root 'build'
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
$dirs = @('res\compiled','gen','classes','dex','out')
foreach ($d in $dirs) { New-Item -ItemType Directory -Force (Join-Path $build $d) | Out-Null }
New-Item -ItemType Directory -Force $OutDir | Out-Null

# ---- 0. 复制源码到 build 目录，可选写入默认服务器地址 ----
$srcTree = Join-Path $build 'src'
Copy-Item (Join-Path $root 'java') $srcTree -Recurse
$prefsSrc = Join-Path $srcTree 'com\yg\worldmap\Prefs.java'
if ($Url) {
  $u = $Url.Trim()
  if (-not $u.EndsWith('/')) { $u += '/' }
  $text = Get-Content $prefsSrc -Raw -Encoding UTF8
  $text = [regex]::Replace($text, 'FALLBACK_SERVER = "[^"]*"', "FALLBACK_SERVER = `"$u`"")
  [IO.File]::WriteAllText($prefsSrc, $text, (New-Object System.Text.UTF8Encoding($false)))
}

# ---- 0b. 生成带正确版本号的 AndroidManifest（aapt2 link 的 --version-code 会被 manifest 里的值覆盖）----
$manifest = Join-Path $build 'AndroidManifest.xml'
$mtxt = [IO.File]::ReadAllText((Join-Path $root 'AndroidManifest.xml'), [Text.Encoding]::UTF8)
$mtxt = [regex]::Replace($mtxt, 'android:versionCode="\d+"', "android:versionCode=`"$VersionCode`"")
$mtxt = [regex]::Replace($mtxt, 'android:versionName="[^"]*"', "android:versionName=`"$Version`"")
if ($mtxt -notmatch 'android:versionCode="' + [regex]::Escape($VersionCode) + '"') {
  throw "无法把 versionCode 写入 manifest（检查 AndroidManifest.xml 里的 android:versionCode）"
}
[IO.File]::WriteAllText($manifest, $mtxt, (New-Object System.Text.UTF8Encoding($false)))

# ---- 1. 编译资源 ----
Write-Host '[1/6] aapt2 compile' -ForegroundColor Cyan
& (Join-Path $bt 'aapt2.exe') compile --dir (Join-Path $root 'res') -o (Join-Path $build 'res\compiled.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile 失败' }

# ---- 2. 链接资源 + 生成 R.java ----
Write-Host '[2/6] aapt2 link' -ForegroundColor Cyan
$unsigned = Join-Path $build 'out\app-unsigned.apk'
& (Join-Path $bt 'aapt2.exe') link `
  -o $unsigned `
  -I $jar `
  --manifest $manifest `
  --java (Join-Path $build 'gen') `
  --min-sdk-version 24 `
  --target-sdk-version 34 `
  --version-code $VersionCode `
  --version-name $Version `
  --auto-add-overlay `
  (Join-Path $build 'res\compiled.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link 失败' }

# ---- 3. javac ----
Write-Host '[3/6] javac' -ForegroundColor Cyan
$sources = @()
$sources += Get-ChildItem $srcTree -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$sources += Get-ChildItem (Join-Path $build 'gen') -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$srcList = Join-Path $build 'sources.txt'
[IO.File]::WriteAllLines($srcList, $sources)
$classes = Join-Path $build 'classes'
& javac --release 11 -encoding UTF-8 -nowarn -classpath $jar -d $classes "@$srcList"
if ($LASTEXITCODE -ne 0) { throw 'javac 失败' }

# ---- 4. d8 生成 classes.dex ----
Write-Host '[4/6] d8' -ForegroundColor Cyan
$classFiles = Get-ChildItem $classes -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& (Join-Path $bt 'd8.bat') --release --min-api 24 --lib $jar --output (Join-Path $build 'dex') @classFiles
if ($LASTEXITCODE -ne 0) { throw 'd8 失败' }

# ---- 5. 把 classes.dex 塞进 APK（不压缩，便于 zipalign 对齐）----
Write-Host '[5/6] 合并 dex' -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$dexBytes = [IO.File]::ReadAllBytes((Join-Path $build 'dex\classes.dex'))
$zip = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
try {
  $old = $zip.GetEntry('classes.dex'); if ($old) { $old.Delete() }
  $entry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::NoCompression)
  $s = $entry.Open(); $s.Write($dexBytes, 0, $dexBytes.Length); $s.Dispose()
} finally { $zip.Dispose() }

# ---- 6. 对齐 + 签名 ----
Write-Host '[6/6] zipalign + apksigner' -ForegroundColor Cyan
$aligned = Join-Path $build 'out\app-aligned.apk'
& (Join-Path $bt 'zipalign.exe') -f -p 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

$ks = Join-Path $root 'keystore\world-map-release.jks'
$ksPass = $KsPass
$passFile = Join-Path $root 'keystore\keystore.pass'
if (-not $ksPass) {
  if (Test-Path $passFile) {
    $ksPass = (Get-Content $passFile -Raw).Trim()
  } elseif (Test-Path $ks) {
    throw '密钥库已存在但缺少口令文件 android/keystore/keystore.pass，请用 -KsPass 传入原签名口令'
  } else {
    $ksPass = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
    New-Item -ItemType Directory -Force (Split-Path -Parent $passFile) | Out-Null
    Set-Content -Path $passFile -Value $ksPass -NoNewline
    Write-Host '首次构建：已生成随机签名口令并保存到 android/keystore/keystore.pass（请备份，勿提交）' -ForegroundColor Yellow
  }
}
$alias = 'worldmap'
if (-not (Test-Path $ks)) {
  New-Item -ItemType Directory -Force (Split-Path -Parent $ks) | Out-Null
  Write-Host '  生成签名证书（首次）' -ForegroundColor Yellow
  & keytool -genkeypair -v -keystore $ks -alias $alias -keyalg RSA -keysize 2048 -validity 10950 `
    -storepass $ksPass -keypass $ksPass `
    -dname 'CN=YG World Map, OU=Mobile, O=YG, L=Shenzhen, ST=Guangdong, C=CN' 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'keytool 失败' }
}

$final = Join-Path $OutDir ("world-map-$Version-release.apk")
& (Join-Path $bt 'apksigner.bat') sign `
  --ks $ks --ks-pass "pass:$ksPass" --key-pass "pass:$ksPass" --ks-key-alias $alias `
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true `
  --out $final $aligned 2>&1 | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'apksigner 失败' }

& (Join-Path $bt 'apksigner.bat') verify --print-certs $final 2>&1 | Select-Object -First 6 | Out-Host
& (Join-Path $bt 'aapt2.exe') dump badging $final | Select-String -Pattern 'package:|application-label|sdkVersion|targetSdkVersion'
$size = [math]::Round((Get-Item $final).Length / 1KB, 1)
Write-Host "`n✅ 已生成：$final  ($size KB)" -ForegroundColor Green
Write-Host "签书：$ks  (alias=$alias，口令见 android/keystore/keystore.pass)  请自行备份，后续升级必须用同一签名。"
