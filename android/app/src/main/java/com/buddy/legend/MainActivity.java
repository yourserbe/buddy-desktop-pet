package com.buddy.legend;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 《烬火纪元》安卓外壳：把 assets/legend 下的纯静态游戏跑在 WebView 里。
 *
 * 安全与离线约束：
 *  - 不申请 INTERNET 权限；所有资源请求都走 shouldInterceptRequest，
 *    只有 https://legend.app/ 这个虚拟主机才会从 assets 读取，其余一律 403，
 *    因此页面里的 CSP（connect-src 'none'）与「不联网」承诺在安卓端同样成立。
 *  - 用 https 虚拟主机而不是 file://，是为了让页面拿到正常 origin：
 *    CSP 的 script-src 'self' 与 localStorage 存档都依赖它。
 *  - 存档写在应用私有目录的 WebView localStorage 里，卸载应用即清空，
 *    可在游戏「设置 → 导出存档」里复制文本备份。
 */
public class MainActivity extends Activity {
    private static final String HOST = "legend.app";
    private static final String START_URL = "https://" + HOST + "/legend/legend.html";

    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.setBackgroundColor(0xFF120D10);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // 任何离开虚拟主机的跳转都直接拦掉，游戏本身也不做导航。
                return !HOST.equals(uri.getHost());
            }
        });

        web.loadUrl(START_URL);
        applyImmersive();
    }

    /** 只从 assets 提供 legend.app 的资源，其余请求一律拒绝。 */
    private WebResourceResponse serve(Uri uri) {
        if (uri == null || !HOST.equals(uri.getHost())) return blocked();
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/legend/legend.html";
        if (path.contains("..") || path.contains("//")) return blocked();
        String asset = path.startsWith("/") ? path.substring(1) : path;
        try {
            InputStream stream = getAssets().open(asset);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(mimeOf(asset), "utf-8", 200, "OK", headers, stream);
        } catch (IOException e) {
            return new WebResourceResponse(
                "text/plain", "utf-8", 404, "Not Found",
                new HashMap<String, String>(), new ByteArrayInputStream(new byte[0])
            );
        }
    }

    private WebResourceResponse blocked() {
        return new WebResourceResponse(
            "text/plain", "utf-8", 403, "Forbidden",
            new HashMap<String, String>(), new ByteArrayInputStream(new byte[0])
        );
    }

    private static String mimeOf(String asset) {
        if (asset.endsWith(".html")) return "text/html";
        if (asset.endsWith(".js")) return "text/javascript";
        if (asset.endsWith(".css")) return "text/css";
        if (asset.endsWith(".png")) return "image/png";
        if (asset.endsWith(".svg")) return "image/svg+xml";
        if (asset.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    /** 返回键：先关掉游戏里的面板，没有面板时退出应用。 */
    @Override
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript(
            "(function(){try{if(window.LG&&LG.ui&&LG.ui.close){LG.ui.close();return 'closed';}}catch(e){}return 'none';})()",
            value -> {
                if (!"\"closed\"".equals(value)) finish();
            }
        );
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        applyImmersive();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    /** 沉浸式全屏：隐藏状态栏与导航栏。 */
    private void applyImmersive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
            return;
        }
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        );
    }
}
