import fs from 'node:fs';
import path from 'node:path';

const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
const javaDir = path.join('android', 'app', 'src', 'main', 'java', 'in', 'sutra', 'vayga', 'sanchaya');
const mainActivityPath = path.join(javaDir, 'MainActivity.java');

// 1. Patch AndroidManifest.xml with Share Sheet (ACTION_SEND), OAuth deep-link (sanchaya://oauth), & RECORD_AUDIO
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('android.permission.RECORD_AUDIO')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.RECORD_AUDIO" />'
    );
  }

  let extraFilters = '';

  if (!manifest.includes('android.intent.action.SEND')) {
    extraFilters += `
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>`;
  }

  if (!manifest.includes('android:scheme="sanchaya"')) {
    extraFilters += `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="sanchaya" android:host="oauth" />
            </intent-filter>`;
  }

  if (extraFilters) {
    manifest = manifest.replace('</intent-filter>', '</intent-filter>' + extraFilters);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml with Share Sheet, sanchaya://oauth deep link & RECORD_AUDIO.');
}

// 2. Patch MainActivity.java:
//    - Safe Android 15/16 WindowInsets padding so TopBar NEVER collides with status bar / Fold handle / battery
//    - Native SanchayaAndroid.openExternalUrl(url) JS bridge for system-browser Google OAuth
//    - Native Share Sheet & sanchaya://oauth deep-link forwarding into WebView
if (fs.existsSync(javaDir)) {
  const mainJava = `package in.sutra.vayga.sanchaya;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private String pendingShareJson = null;
    private String pendingOAuthJson = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Fix Android 15/16 edge-to-edge overlap: reserve exact status bar, caption handle, cutout & nav bar insets
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        int ivory = Color.parseColor("#FAF8F3");
        getWindow().setStatusBarColor(ivory);
        getWindow().setNavigationBarColor(ivory);

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(true);
            controller.setAppearanceLightNavigationBars(true);
        }

        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot != null) {
            contentRoot.setBackgroundColor(ivory);
            ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                        | WindowInsetsCompat.Type.displayCutout()
                        | WindowInsetsCompat.Type.captionBar()
                );
                int extraTop = bars.top > 0 ? Math.round(4 * getResources().getDisplayMetrics().density) : 0;
                view.setPadding(bars.left, bars.top + extraTop, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentRoot);
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new SanchayaAndroidBridge(), "SanchayaAndroid");
        }

        captureIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureIncomingIntent(intent);
        dispatchPendingEvents();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (pendingShareJson != null || pendingOAuthJson != null) {
            getWindow().getDecorView().postDelayed(this::dispatchPendingEvents, 450);
        }
    }

    private class SanchayaAndroidBridge {
        @JavascriptInterface
        public void openExternalUrl(final String url) {
            runOnUiThread(() -> {
                try {
                    Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(browserIntent);
                } catch (Exception ignored) {
                }
            });
        }
    }

    private void captureIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();

        // 1. Handle Share Sheet (ACTION_SEND)
        if (Intent.ACTION_SEND.equals(action) && type != null && type.startsWith("text/")) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (text != null && !text.trim().isEmpty()) {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("text", text.trim());
                    if (subject != null) obj.put("title", subject.trim());
                    pendingShareJson = obj.toString();
                } catch (Exception ignored) {
                }
            }
            return;
        }

        // 2. Handle Google OAuth Bridge deep link (sanchaya://oauth#access_token=...&expires_in=...)
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            Uri uri = intent.getData();
            if ("sanchaya".equalsIgnoreCase(uri.getScheme()) && "oauth".equalsIgnoreCase(uri.getHost())) {
                String frag = uri.getFragment();
                String query = (frag != null && !frag.isEmpty()) ? frag : uri.getEncodedQuery();
                if (query != null && !query.isEmpty()) {
                    try {
                        Uri parsed = Uri.parse("https://local/?" + query);
                        String accessToken = parsed.getQueryParameter("access_token");
                        String expiresIn = parsed.getQueryParameter("expires_in");
                        String error = parsed.getQueryParameter("error");
                        JSONObject obj = new JSONObject();
                        if (accessToken != null) obj.put("accessToken", accessToken);
                        if (expiresIn != null) obj.put("expiresIn", expiresIn);
                        if (error != null) obj.put("error", error);
                        pendingOAuthJson = obj.toString();
                    } catch (Exception ignored) {
                    }
                }
            }
        }
    }

    private void dispatchPendingEvents() {
        if (this.bridge == null) return;
        WebView wv = this.bridge.getWebView();
        if (wv == null) return;

        if (pendingShareJson != null) {
            final String payload = pendingShareJson;
            pendingShareJson = null;
            wv.post(() -> {
                String js = "window.__SANCHAYA_PENDING_SHARE__ = " + payload + ";"
                    + "window.dispatchEvent(new CustomEvent('sanchaya-android-share', { detail: " + payload + " }));";
                wv.evaluateJavascript(js, null);
            });
        }

        if (pendingOAuthJson != null) {
            final String payload = pendingOAuthJson;
            pendingOAuthJson = null;
            wv.post(() -> {
                String js = "window.__SANCHAYA_PENDING_OAUTH__ = " + payload + ";"
                    + "window.dispatchEvent(new CustomEvent('sanchaya-android-oauth', { detail: " + payload + " }));";
                wv.evaluateJavascript(js, null);
            });
        }
    }
}
`;
  fs.writeFileSync(mainActivityPath, mainJava, 'utf8');
  console.log('Patched MainActivity.java with Android 15/16 WindowInsets, Share Sheet & Chrome OAuth bridge.');
}

// 3. Copy Sanchaya app icon into Android mipmap resources if available
const srcIcon = path.join('public', 'icons', 'icon-512.png');
if (fs.existsSync(srcIcon)) {
  const resBase = path.join('android', 'app', 'src', 'main', 'res');
  for (const density of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
    const dir = path.join(resBase, density);
    if (fs.existsSync(dir)) {
      fs.copyFileSync(srcIcon, path.join(dir, 'ic_launcher.png'));
      fs.copyFileSync(srcIcon, path.join(dir, 'ic_launcher_round.png'));
      fs.copyFileSync(srcIcon, path.join(dir, 'ic_launcher_foreground.png'));
    }
  }
  console.log('Copied Sanchaya app icons into Android mipmap folders.');
}
