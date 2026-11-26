package com.yg.worldmap;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

/**
 * World Map 安卓壳：WebView 打开已部署的站点，补齐定位、外链唤起（高德/Apple 地图）、下载、返回键。
 */
public class MainActivity extends android.app.Activity {

    private static final String TAG = "WorldMap";
    private static final int REQ_LOCATION = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;

    private WebView web;
    private ProgressBar progress;
    private LinearLayout errorPanel;
    private TextView errorText;

    private ValueCallback<Uri[]> fileCallback;
    private boolean sslAllowedOnce = false;
    private String loadedUrl = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        web = findViewById(R.id.webview);
        progress = findViewById(R.id.progress);
        errorPanel = findViewById(R.id.errorPanel);
        errorText = findViewById(R.id.errorText);

        Button retry = findViewById(R.id.retryBtn);
        Button settings = findViewById(R.id.settingsBtn);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                errorPanel.setVisibility(View.GONE);
                web.setVisibility(View.VISIBLE);
                loadSite(Prefs.serverOrDefault(MainActivity.this));
            }
        });
        settings.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { openSetup(); }
        });

        setupWebView();
        askLocationPermission();

        if (Prefs.server(this).isEmpty() && !Prefs.hasBakedServer()) {
            showNoServer();        // 首次启动：引导配置，不盲目加载默认地址
        } else {
            loadSite(Prefs.serverOrDefault(this));
        }
    }

    /** 未配置服务器时的引导界面（复用错误面板，避免空白页）。 */
    private void showNoServer() {
        progress.setVisibility(View.GONE);
        web.setVisibility(View.INVISIBLE);
        errorText.setText("还没有设置服务器地址\n\n请填写已部署的 World Map 地址，例如：\nhttps://map.example.com\nhttp://1.2.3.4:8787");
        errorPanel.setVisibility(View.VISIBLE);
        openSetup();
    }

    private void openSetup() {
        Intent i = new Intent(this, SetupActivity.class);
        i.putExtra(SetupActivity.EXTRA_CURRENT, Prefs.server(this));
        startActivity(i);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        // 关闭 WebView 的「强制深色」：站点本身有 prefers-color-scheme 深色样式，地图也自带深色底图；
        // 让系统再反转一次会把地图和玻璃界面反成灰白（真机上实测到过）。
        if (Build.VERSION.SDK_INT >= 33) {
            s.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= 29) {
            s.setForceDark(WebSettings.FORCE_DARK_OFF);
        }
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSupportMultipleWindows(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " WorldMapAndroid/1.0");
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }

        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.setBackgroundColor(0xFF0F1216);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener(new DownloadListener() {
            @Override public void onDownloadStart(String url, String ua, String disposition, String mime, long size) {
                try {
                    String name = URLUtil.guessFileName(url, disposition, mime);
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                    req.addRequestHeader("User-Agent", ua);
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null) req.addRequestHeader("Cookie", cookie);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "开始下载：" + name, Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "下载失败", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void loadSite(String url) {
        loadedUrl = url;
        web.loadUrl(url);
    }

    private final class Client extends WebViewClient {

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handle(Uri.parse(request.getUrl().toString()));
        }

        @SuppressWarnings("deprecation")
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handle(Uri.parse(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            progress.setVisibility(View.GONE);
            sslAllowedOnce = false;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            progress.setVisibility(View.VISIBLE);
            errorPanel.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showError();
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            showError();
        }

        @Override
        public void onReceivedSslError(final WebView view, final SslErrorHandler handler, SslError error) {
            if (sslAllowedOnce) { handler.proceed(); return; }
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("证书校验失败")
                    .setMessage("目标站点证书无效（常见于自签证书或 IP 直连）。\n继续访问会降低安全性，仅建议在测试环境使用。\n\n" + error.getUrl())
                    .setPositiveButton("继续访问", new DialogInterface.OnClickListener() {
                        @Override public void onClick(DialogInterface d, int w) { sslAllowedOnce = true; handler.proceed(); }
                    })
                    .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                        @Override public void onClick(DialogInterface d, int w) { handler.cancel(); }
                    })
                    .show();
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            progress.setProgress(newProgress);
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(final String origin, final GeolocationPermissions.Callback callback) {
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("允许使用位置")
                    .setMessage(origin + " 请求获取你的位置，用于显示当前位置与规划路线。")
                    .setPositiveButton("允许", new DialogInterface.OnClickListener() {
                        @Override public void onClick(DialogInterface d, int w) { callback.invoke(origin, true, true); }
                    })
                    .setNegativeButton("拒绝", new DialogInterface.OnClickListener() {
                        @Override public void onClick(DialogInterface d, int w) { callback.invoke(null, false, false); }
                    })
                    .show();
        }

        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(new Runnable() {
                @Override public void run() { request.grant(request.getResources()); }
            });
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = cb;
            try {
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE_CHOOSER);
                return true;
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean dialog, boolean userGesture, Message resultMsg) {
            return false;
        }
    }

    /** 处理链接：同站内继续用 WebView，其余交给系统（高德/Apple 地图、拨号、邮件、下载等）。 */
    private boolean handle(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost();

        if ("http".equals(scheme) || "https".equals(scheme)) {
            String currentHost = Uri.parse(loadedUrl == null ? "" : loadedUrl).getHost();
            if (currentHost != null && (host.equals(currentHost)
                    || host.endsWith("." + currentHost))) {
                return false; // 站内导航，交给 WebView
            }
            openExternal(uri);
            return true;
        }

        // amapuri:// / androidamap:// / iosamap:// / maps:// / tel: / mailto: / geo:
        if ("amapuri".equals(scheme) || "androidamap".equals(scheme) || "iosamap".equals(scheme)
                || "baidumap".equals(scheme) || "qqmap".equals(scheme)) {
            if (openAmap(uri)) return true;
        }
        if ("tel".equals(scheme) || "mailto".equals(scheme) || "sms".equals(scheme) || "geo".equals(scheme)) {
            openExternal(uri);
            return true;
        }
        openExternal(uri);
        return true;
    }

    private boolean openAmap(Uri uri) {
        Intent i = new Intent(Intent.ACTION_VIEW, uri);
        i.addCategory(Intent.CATEGORY_BROWSABLE);
        i.setPackage("com.autonavi.minimap");
        try {
            startActivity(i);
            return true;
        } catch (ActivityNotFoundException e) {
            // 未安装高德 → 用高德网页版 or 系统选择器
            try {
                Intent web = new Intent(Intent.ACTION_VIEW, uri);
                web.addCategory(Intent.CATEGORY_BROWSABLE);
                startActivity(web);
                return true;
            } catch (ActivityNotFoundException e2) {
                Toast.makeText(this, "未安装高德地图，无法打开导航", Toast.LENGTH_SHORT).show();
                return true;
            }
        }
    }

    private void openExternal(Uri uri) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "没有可打开该链接的应用", Toast.LENGTH_SHORT).show();
        }
    }

    private void showError() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                progress.setVisibility(View.GONE);
                if (web.getUrl() != null && !web.getUrl().startsWith("http")) return;
                errorText.setText(getString(R.string.net_error)
                        + "\n\n当前地址：" + loadedUrl);
                errorPanel.setVisibility(View.VISIBLE);
            }
        });
    }

    private boolean askedLocation = false;

    private void askLocationPermission() {
        if (askedLocation) return;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            askedLocation = true;
            return;
        }
        // 延后申请，避免和设置页/首屏同时弹出打断流程
        web.postDelayed(new Runnable() {
            @Override public void run() {
                if (askedLocation) return;
                askedLocation = true;
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                }, REQ_LOCATION);
            }
        }, 1500);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_LOCATION) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            if (!ok) Toast.makeText(this, "未授权定位，地图将无法显示当前位置", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (fileCallback == null) return;
            Uri[] out = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getData() != null) {
                    out = new Uri[]{data.getData()};
                } else if (data.getClipData() != null) {
                    List<Uri> list = new ArrayList<>();
                    for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                        list.add(data.getClipData().getItemAt(i).getUri());
                    }
                    out = list.toArray(new Uri[0]);
                }
            }
            fileCallback.onReceiveValue(out);
            fileCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (Prefs.server(this).isEmpty() && !Prefs.hasBakedServer()) {
            if (loadedUrl != null) {
                web.setVisibility(View.INVISIBLE);
                errorPanel.setVisibility(View.VISIBLE);
            }
            return;
        }
        String target = Prefs.serverOrDefault(this);
        if (loadedUrl == null || !target.equals(loadedUrl)) {
            errorPanel.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            loadSite(target);
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (web.canGoBack()) {
                web.goBack();
                return true;
            }
            new AlertDialog.Builder(this)
                    .setTitle("退出应用？")
                    .setItems(new CharSequence[]{"修改服务器地址", "退出", "取消"}, new DialogInterface.OnClickListener() {
                        @Override public void onClick(DialogInterface d, int which) {
                            if (which == 0) openSetup();
                            else if (which == 1) finish();
                        }
                    })
                    .show();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        try {
            if (web != null) {
                web.loadUrl("about:blank");
                web.destroy();
            }
        } catch (Exception e) {
            Log.w(TAG, "destroy webview", e);
        }
        super.onDestroy();
    }
}
