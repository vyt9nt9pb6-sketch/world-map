package com.yg.worldmap;

import android.content.Context;
import android.content.SharedPreferences;

/** 应用设置：服务器地址等。 */
public final class Prefs {
    private static final String NAME = "world_map_prefs";
    public static final String KEY_SERVER = "server_url";
    /** 出厂演示地址（仅当用户手动清空设置时兜底）。 */
    public static final String DEMO_SERVER = "https://world-map.kwok-worldmap.workers.dev/";
    /** 打包时由 build.ps1 -Url 替换这一行；保持与 DEMO_SERVER 相同表示「未写死」。 */
    public static final String FALLBACK_SERVER = "https://world-map.kwok-worldmap.workers.dev/";

    private Prefs() {}

    /** 打包时是否写死了自有地址（写死则首启直接进站，不再强制配置）。 */
    public static boolean hasBakedServer() {
        return !DEMO_SERVER.equals(FALLBACK_SERVER);
    }

    public static SharedPreferences get(Context c) {
        return c.getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    public static String server(Context c) {
        String v = get(c).getString(KEY_SERVER, "");
        if (v == null || v.trim().isEmpty()) return "";
        return normalize(v);
    }

    public static String serverOrDefault(Context c) {
        String v = server(c);
        return v.isEmpty() ? FALLBACK_SERVER : v;
    }

    public static void setServer(Context c, String url) {
        get(c).edit().putString(KEY_SERVER, normalize(url)).apply();
    }

    /** 补全协议、去掉末尾多余空格，保证以 / 结尾。 */
    public static String normalize(String raw) {
        String v = raw == null ? "" : raw.trim();
        if (v.isEmpty()) return "";
        if (!v.startsWith("http://") && !v.startsWith("https://")) {
            v = "https://" + v;
        }
        if (!v.endsWith("/")) v = v + "/";
        return v;
    }
}
