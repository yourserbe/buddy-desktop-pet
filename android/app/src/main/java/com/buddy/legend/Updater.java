package com.buddy.legend;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.Settings;
import android.util.Log;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * 《烬火纪元》安卓版的自动更新。
 *
 * 游戏本体依然完全离线：WebView 只认 legend.app 这个虚拟主机，页面 CSP 也是 connect-src 'none'。
 * 这里申请到的 INTERNET 权限只被本类使用，用途只有三件事：拉更新清单、下载安装包、交给系统安装。
 *
 * 更新通道是仓库里的一份 JSON 清单（android/latest.json），同时发布在两个地址上，
 * 任意一个能通就能完成检查 —— 国内直连 GitHub 时常只有一个可用：
 *   1. Releases 附件：.../releases/download/android-latest/android-latest.json
 *   2. main 分支原文：.../raw/main/android/latest.json
 *
 * 安装包只信清单里的 SHA-256：下载完成后哈希对不上就丢弃，绝不把来历不明的包交给系统安装。
 * 覆盖安装本身由系统校验签名（必须与已装版本同一个 keystore），签名不一致系统会直接拒绝。
 */
final class Updater {

    private static final String TAG = "LegendUpdater";
    private static final String PREFS = "legend.update";
    private static final String KEY_IGNORED = "ignoredVersionCode";
    private static final String KEY_LAST_CHECK = "lastCheckAt";

    private static final String[] MANIFEST_URLS = {
        "https://github.com/yourserbe/buddy-desktop-pet/releases/download/android-latest/android-latest.json",
        "https://raw.githubusercontent.com/yourserbe/buddy-desktop-pet/main/android/latest.json"
    };

    private static final String UA = "JinHuoJiYuan-Updater";
    private static final int CONNECT_TIMEOUT = 15000;
    private static final int READ_TIMEOUT = 30000;
    private static final int MANIFEST_MAX_BYTES = 64 * 1024;
    /** 清单与安装包体积上限：正常只有几百 KB，超过这个数基本可以断定拿到了错误响应。 */
    private static final long APK_MAX_BYTES = 64L * 1024 * 1024;

    /** 远端清单里描述的一个版本。 */
    static final class Update {
        final int versionCode;
        final String versionName;
        final String apkUrl;
        final String sha256;
        final long size;
        final String notes;

        Update(int versionCode, String versionName, String apkUrl, String sha256, long size, String notes) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.apkUrl = apkUrl;
            this.sha256 = sha256;
            this.size = size;
            this.notes = notes;
        }
    }

    interface CheckListener {
        /** update 为 null 表示没有新版本或检查失败（失败时 error 非空）。 */
        void onChecked(Update update, String error);
    }

    interface DownloadListener {
        /** percent < 0 表示服务端没给长度，进度未知。 */
        void onProgress(int percent);

        void onFinished(File apk, String error);
    }

    /** 下载句柄：把 cancelled 置 true 即可中断，文件会在下次检查时被清掉。 */
    static final class Handle {
        volatile boolean cancelled;
    }

    private Updater() {
    }

    /* ───────────── 对外接口 ───────────── */

    static String localVersionName() {
        return BuildConfig.VERSION_NAME;
    }

    static int localVersionCode() {
        return BuildConfig.VERSION_CODE;
    }

    /** 用户点过「忽略此版本」的版本号：自动检查不会再为它弹窗。 */
    static int ignoredVersionCode(Context context) {
        return prefs(context).getInt(KEY_IGNORED, 0);
    }

    static void ignore(Context context, int versionCode) {
        prefs(context).edit().putInt(KEY_IGNORED, versionCode).apply();
    }

    static long lastCheckAt(Context context) {
        return prefs(context).getLong(KEY_LAST_CHECK, 0L);
    }

    /** 后台线程拉清单并比对版本号，结果回到主线程。 */
    static void check(final Activity activity, final CheckListener listener) {
        new Thread(() -> {
            Update found = null;
            String error = null;
            for (String url : MANIFEST_URLS) {
                try {
                    found = parse(fetchText(url));
                    if (found != null) break;
                } catch (Exception e) {
                    Log.w(TAG, "清单不可用: " + url, e);
                    error = describe(e);
                }
            }
            if (found != null && found.versionCode <= localVersionCode()) found = null;
            if (found != null) prefs(activity).edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply();
            final Update result = found;
            final String err = found == null && error != null ? error : null;
            activity.runOnUiThread(() -> listener.onChecked(result, err));
        }, "legend-update-check").start();
    }

    /**
     * 后台线程下载 + SHA-256 校验，结果回到主线程。
     * 已经下好且哈希正确的包会直接复用，不会重复下载。
     */
    static Handle download(final Activity activity, final Update update, final DownloadListener listener) {
        final Handle handle = new Handle();
        new Thread(() -> {
            File apk = null;
            String error = null;
            try {
                File dir = new File(activity.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建下载目录");
                File target = new File(dir, "JinHuoJiYuan-" + update.versionCode + ".apk");
                if (!isVerified(target, update)) {
                    File part = new File(dir, target.getName() + ".part");
                    fetchTo(activity, update, part, handle, listener);
                    if (!update.sha256.equals(sha256(part))) throw new IOException("安装包校验失败（SHA-256 与清单不一致）");
                    if (update.size > 0 && part.length() != update.size) throw new IOException("安装包大小与清单不一致");
                    if (target.exists() && !target.delete()) throw new IOException("无法替换旧安装包");
                    if (!part.renameTo(target)) throw new IOException("无法保存安装包");
                }
                apk = target;
            } catch (Exception e) {
                Log.w(TAG, "下载失败", e);
                error = describe(e);
            }
            final File result = apk;
            final String err = error;
            activity.runOnUiThread(() -> listener.onFinished(result, err));
        }, "legend-update-download").start();
        return handle;
    }

    /**
     * 交给系统安装。返回 false 表示当前还没被允许安装未知来源应用，
     * 调用方应先引导用户去系统设置里打开（见 openInstallPermissionSettings）。
     */
    static boolean install(Activity activity, File apk) {
        if (apk == null || !apk.exists()) return false;
        if (!activity.getPackageManager().canRequestPackageInstalls()) return false;
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity.startActivity(intent);
        return true;
    }

    static void openInstallPermissionSettings(Activity activity) {
        Intent intent = new Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + activity.getPackageName())
        );
        activity.startActivity(intent);
    }

    /** 清掉下载缓存（启动时调用，避免旧版本安装包长期占空间）。 */
    static void purgeOldDownloads(Context context) {
        File dir = new File(context.getCacheDir(), "updates");
        File[] files = dir.listFiles();
        if (files == null) return;
        String keep = "JinHuoJiYuan-" + localVersionCode() + ".apk";
        for (File f : files) {
            if (!f.getName().equals(keep) && !f.delete()) Log.w(TAG, "清理失败: " + f.getName());
        }
    }

    /* ───────────── 清单解析 ───────────── */

    private static Update parse(String text) throws Exception {
        JSONObject json = new JSONObject(text);
        int versionCode = json.optInt("versionCode", 0);
        String versionName = json.optString("versionName", "");
        String apkUrl = json.optString("apkUrl", "");
        String sha256 = json.optString("sha256", "").toLowerCase(Locale.US);
        long size = json.optLong("size", 0L);
        if (versionCode <= 0) throw new IOException("清单缺少 versionCode");
        if (versionName.isEmpty()) throw new IOException("清单缺少 versionName");
        if (!apkUrl.startsWith("https://")) throw new IOException("清单里的 apkUrl 必须是 https");
        if (sha256.length() != 64) throw new IOException("清单缺少可用的 sha256");
        if (size > APK_MAX_BYTES) throw new IOException("清单声明的安装包体积异常");
        return new Update(versionCode, versionName, apkUrl, sha256, size, readNotes(json));
    }

    private static String readNotes(JSONObject json) {
        StringBuilder sb = new StringBuilder();
        JSONArray notes = json.optJSONArray("notes");
        if (notes != null) {
            for (int i = 0; i < notes.length(); i++) {
                String line = notes.optString(i, "").trim();
                if (line.isEmpty()) continue;
                if (sb.length() > 0) sb.append('\n');
                sb.append("· ").append(line);
            }
        }
        return sb.toString();
    }

    /* ───────────── 网络 ───────────── */

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(CONNECT_TIMEOUT);
        conn.setReadTimeout(READ_TIMEOUT);
        conn.setRequestProperty("User-Agent", UA);
        conn.setRequestProperty("Accept-Encoding", "identity");
        return conn;
    }

    private static String fetchText(String url) throws IOException {
        HttpURLConnection conn = open(url);
        try {
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + code);
            try (InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[MANIFEST_MAX_BYTES + 1];
                int total = 0;
                int n;
                while ((n = in.read(buf, total, buf.length - total)) > 0) {
                    total += n;
                    if (total > MANIFEST_MAX_BYTES) throw new IOException("清单过大");
                }
                return new String(buf, 0, total, "UTF-8");
            }
        } finally {
            conn.disconnect();
        }
    }

    private static void fetchTo(Activity activity, Update update, File part, Handle handle, DownloadListener listener)
        throws IOException {
        HttpURLConnection conn = open(update.apkUrl);
        try {
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + code);
            long expected = conn.getContentLengthLong();
            if (expected > APK_MAX_BYTES) throw new IOException("安装包体积异常");
            long done = 0;
            int lastPercent = -2;
            byte[] buf = new byte[16 * 1024];
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (handle.cancelled) throw new IOException("已取消下载");
                    out.write(buf, 0, n);
                    done += n;
                    if (done > APK_MAX_BYTES) throw new IOException("安装包体积异常");
                    int percent = expected > 0 ? (int) (done * 100 / expected) : -1;
                    if (percent != lastPercent) {
                        lastPercent = percent;
                        activity.runOnUiThread(() -> listener.onProgress(percent));
                    }
                }
                out.flush();
            }
        } finally {
            conn.disconnect();
        }
    }

    /* ───────────── 校验与工具 ───────────── */

    private static boolean isVerified(File file, Update update) {
        if (!file.exists()) return false;
        if (update.size > 0 && file.length() != update.size) return false;
        try {
            return update.sha256.equals(sha256(file));
        } catch (IOException e) {
            return false;
        }
    }

    private static String sha256(File file) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IOException("设备不支持 SHA-256", e);
        }
        byte[] buf = new byte[16 * 1024];
        try (InputStream in = new FileInputStream(file)) {
            int n;
            while ((n = in.read(buf)) > 0) digest.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder(64);
        for (byte b : digest.digest()) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String describe(Exception e) {
        String msg = e.getMessage();
        return msg == null || msg.isEmpty() ? e.getClass().getSimpleName() : msg;
    }
}
