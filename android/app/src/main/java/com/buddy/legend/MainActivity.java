package com.buddy.legend;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 《烬火纪元》安卓外壳：把 assets/legend 下的纯静态游戏跑在 WebView 里。
 *
 * 安全与离线约束：
 *  - 游戏本体不联网：所有资源请求都走 shouldInterceptRequest，只有 https://legend.app/
 *    这个虚拟主机才会从 assets 读取，其余一律 403；页面里的 CSP（connect-src 'none'）也照旧生效。
 *  - 用 https 虚拟主机而不是 file://，是为了让页面拿到正常 origin：
 *    CSP 的 script-src 'self' 与 localStorage 存档都依赖它。
 *  - 存档写在应用私有目录的 WebView localStorage 里，卸载应用即清空，
 *    可在游戏「设置 → 导出存档」里复制文本备份。
 *  - INTERNET 权限只给 Updater 用（检查更新 / 下载安装包），游戏页面拿不到它：
 *    唯一暴露给页面的桥只有版本号与「检查更新」这一个动作。
 */
public class MainActivity extends Activity {
    private static final String HOST = "legend.app";
    private static final String START_URL = "https://" + HOST + "/legend/legend.html";
    /** 启动后隔多久做一次静默更新检查（等游戏先出画面）。 */
    private static final long AUTO_CHECK_DELAY_MS = 4000L;

    private WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());

    /** 已下载好、只差用户去系统设置里放行「安装未知应用」的包。 */
    private File pendingApk;
    private Updater.Handle downloadHandle;
    private boolean dialogShowing;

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

        // 游戏「设置 → 版本」里的检查更新按钮通过这个桥触发原生更新流程。
        web.addJavascriptInterface(new Bridge(), "LegendNative");

        web.loadUrl(START_URL);
        applyImmersive();

        Updater.purgeOldDownloads(this);
        main.postDelayed(() -> checkUpdate(false), AUTO_CHECK_DELAY_MS);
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

    /* ───────────── 更新流程 ───────────── */

    /** 页面可见的桥：只有版本号和一个「检查更新」动作，不暴露任何文件或网络能力。 */
    private final class Bridge {
        @JavascriptInterface
        public String version() {
            return Updater.localVersionName();
        }

        @JavascriptInterface
        public int versionCode() {
            return Updater.localVersionCode();
        }

        @JavascriptInterface
        public void checkUpdate() {
            main.post(() -> MainActivity.this.checkUpdate(true));
        }
    }

    /**
     * manual=true 时由玩家在设置里点的，没更新也会明确回话；
     * manual=false 是启动时的静默检查，只在确实有新版本时弹窗，且跳过被忽略的版本。
     */
    private void checkUpdate(final boolean manual) {
        if (dialogShowing) return;
        final AlertDialog waiting = manual ? message("检查更新", "正在连接更新服务器…", null) : null;
        Updater.check(this, (update, error) -> {
            if (waiting != null) waiting.dismiss();
            if (update == null) {
                if (manual) {
                    if (error != null) message("检查更新失败", "没能连上更新服务器：\n" + error + "\n\n稍后再试一次，或直接去仓库下载新包。", null);
                    else message("已是最新版本", "当前版本 " + Updater.localVersionName() + " 已是最新。", null);
                }
                return;
            }
            if (!manual && update.versionCode <= Updater.ignoredVersionCode(this)) return;
            showUpdateDialog(update);
        });
    }

    private void showUpdateDialog(final Updater.Update update) {
        StringBuilder body = new StringBuilder();
        body.append("当前版本 ").append(Updater.localVersionName())
            .append("\n新版本 ").append(update.versionName);
        if (update.notes != null && !update.notes.isEmpty()) {
            body.append("\n\n更新内容：\n").append(update.notes);
        }
        body.append("\n\n更新不会动你的存档，下载完成后由系统弹出安装确认。");
        dialogShowing = true;
        new AlertDialog.Builder(this)
            .setTitle("发现新版本 " + update.versionName)
            .setMessage(body.toString())
            .setCancelable(true)
            .setOnDismissListener(d -> dialogShowing = false)
            .setPositiveButton("立即更新", (d, which) -> startDownload(update))
            .setNeutralButton("忽略此版本", (d, which) -> {
                Updater.ignore(this, update.versionCode);
                toast("已忽略 " + update.versionName + "，有新版本时仍会提示");
            })
            .setNegativeButton("以后再说", null)
            .show();
    }

    private void startDownload(final Updater.Update update) {
        final ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        final TextView label = new TextView(this);
        label.setText("正在下载…");
        label.setTextColor(Color.parseColor("#E8DCC8"));
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        box.addView(label);
        box.addView(bar, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        dialogShowing = true;
        final AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("下载 " + update.versionName)
            .setView(box)
            .setCancelable(false)
            .setNegativeButton("取消", (d, which) -> {
                if (downloadHandle != null) downloadHandle.cancelled = true;
            })
            .setOnDismissListener(d -> dialogShowing = false)
            .create();
        dialog.show();

        downloadHandle = Updater.download(this, update, new Updater.DownloadListener() {
            @Override
            public void onProgress(int percent) {
                if (percent < 0) {
                    bar.setIndeterminate(true);
                    label.setText("正在下载…");
                } else {
                    bar.setIndeterminate(false);
                    bar.setProgress(percent);
                    label.setText("正在下载… " + percent + "%");
                }
            }

            @Override
            public void onFinished(File apk, String error) {
                dialog.dismiss();
                downloadHandle = null;
                if (apk == null) {
                    if (error != null && !"已取消下载".equals(error)) {
                        message("更新失败", "安装包没能下载完成：\n" + error, null);
                    } else {
                        toast("已取消更新");
                    }
                    return;
                }
                installOrAskPermission(apk);
            }
        });
    }

    /** 能直接装就装；被系统拦下时先记住包，提示去设置里放行后回到应用再自动继续。 */
    private void installOrAskPermission(File apk) {
        if (Updater.install(this, apk)) {
            pendingApk = null;
            return;
        }
        pendingApk = apk;
        dialogShowing = true;
        new AlertDialog.Builder(this)
            .setTitle("需要允许安装应用")
            .setMessage("系统默认不允许应用自行安装新版本。\n\n点「去设置」后，打开「允许来自此来源的应用」再返回游戏，更新会自动继续。")
            .setCancelable(true)
            .setOnDismissListener(d -> dialogShowing = false)
            .setPositiveButton("去设置", (d, which) -> Updater.openInstallPermissionSettings(this))
            .setNegativeButton("稍后", (d, which) -> pendingApk = null)
            .show();
    }

    private AlertDialog message(String title, String body, DialogInterface.OnClickListener ok) {
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(body)
            .setPositiveButton("好", ok)
            .create();
        dialog.show();
        return dialog;
    }

    private void toast(String text) {
        Toast toast = Toast.makeText(this, text, Toast.LENGTH_SHORT);
        toast.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.BOTTOM, 0, 180);
        toast.show();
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
        // 从「安装未知应用」设置页回来：权限放行后把之前下好的包装上去。
        if (pendingApk != null && !dialogShowing
            && getPackageManager().canRequestPackageInstalls()) {
            File apk = pendingApk;
            pendingApk = null;
            if (!Updater.install(this, apk)) pendingApk = apk;
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    /** 沉浸式全屏：隐藏状态栏与导航栏，并让画面真正铺到屏幕顶部（Android 11+ 需显式关闭 decor 内边距）。 */
    private void applyImmersive() {
        web.setFitsSystemWindows(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // 关键：只隐藏状态栏不够，decor 仍按状态栏高度留出顶部空洞，黑边就是这么来的。
            getWindow().setDecorFitsSystemWindows(false);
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
