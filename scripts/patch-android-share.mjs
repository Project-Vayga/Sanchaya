import fs from 'node:fs';
import path from 'node:path';

const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
const appGradlePath = path.join('android', 'app', 'build.gradle');
const javaDir = path.join('android', 'app', 'src', 'main', 'java', 'in', 'sutra', 'vayga', 'sanchaya');
const mainActivityPath = path.join(javaDir, 'MainActivity.java');

// 1. Add androidx.browser:browser:1.8.0 for auto-closing Chrome Custom Tabs
if (fs.existsSync(appGradlePath)) {
  let gradle = fs.readFileSync(appGradlePath, 'utf8');
  if (!gradle.includes('androidx.browser:browser')) {
    gradle = gradle.replace(
      'dependencies {',
      'dependencies {\n    implementation "androidx.browser:browser:1.8.0"'
    );
    fs.writeFileSync(appGradlePath, gradle, 'utf8');
    console.log('Added androidx.browser:browser:1.8.0 to android/app/build.gradle.');
  }
}

// 2. Patch AndroidManifest.xml with Share Sheet (ACTION_SEND), OAuth deep-link (sanchaya://oauth), singleTask & RECORD_AUDIO
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('android.permission.RECORD_AUDIO')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.RECORD_AUDIO" />'
    );
  }

  // Ensure MainActivity uses singleTask so Chrome Custom Tab closes cleanly when sanchaya://oauth returns!
  if (!manifest.includes('android:launchMode="singleTask"')) {
    if (/android:launchMode="[^"]+"/.test(manifest)) {
      manifest = manifest.replace(/android:launchMode="[^"]+"/, 'android:launchMode="singleTask"');
    } else {
      manifest = manifest.replace('<activity', '<activity\n            android:launchMode="singleTask"');
    }
  }

  // Ensure MainActivity resizes cleanly above Gboard/soft keyboard on Pixel Fold & Android tablets
  if (!manifest.includes('android:windowSoftInputMode')) {
    manifest = manifest.replace('<activity', '<activity\n            android:windowSoftInputMode="adjustResize"');
  }

  let extraFilters = '';

  if (!manifest.includes('android.intent.action.SEND')) {
    extraFilters += `
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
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
  console.log('Patched AndroidManifest.xml with singleTask, Share Sheet, sanchaya://oauth & RECORD_AUDIO.');
}

// 3. Patch MainActivity.java:
//    - Android 15/16 WindowInsets (systemBars + displayCutout + captionBar + 6dp Fold clearance)
//    - Auto-closing Chrome Custom Tabs (CustomTabsIntent tinted #FAF8F3) for Google OAuth
//    - Native In-App Capture WebView Dialog (openCaptureBrowser) for hard/logged-in paywalled articles
//    - Share Sheet & OAuth deep-link dispatch into Sanchaya WebView
if (fs.existsSync(javaDir)) {
  const mainJava = `package in.sutra.vayga.sanchaya;

import android.app.Dialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Base64;
import android.util.TypedValue;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private String pendingShareJson = null;
    private String pendingOAuthJson = null;
    private Dialog captureDialog = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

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
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int extraTop = bars.top > 0 ? Math.round(6 * getResources().getDisplayMetrics().density) : 0;
                int bottomPad = Math.max(bars.bottom, ime.bottom);
                view.setPadding(bars.left, bars.top + extraTop, bars.right, bottomPad);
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

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void dispatchCapturedPageToApp(final String payloadJson) {
        if (this.bridge == null) return;
        WebView wv = this.bridge.getWebView();
        if (wv == null) return;
        wv.post(() -> {
            String js = "window.__SANCHAYA_CAPTURED_PAGE__ = " + payloadJson + ";"
                + "window.dispatchEvent(new CustomEvent('sanchaya-android-captured-page', { detail: " + payloadJson + " }));";
            wv.evaluateJavascript(js, null);
        });
    }

    private void showCaptureBrowserDialog(final String targetUrl) {
        if (captureDialog != null && captureDialog.isShowing()) {
            try { captureDialog.dismiss(); } catch (Exception ignored) {}
        }

        final Dialog dialog = new Dialog(MainActivity.this, android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        final boolean[] delivered = new boolean[] { false };

        int ivory = Color.parseColor("#FAF8F3");
        int ink = Color.parseColor("#1C1E21");
        int terracotta = Color.parseColor("#D8522B");
        int border = Color.parseColor("#E2DDD2");

        LinearLayout root = new LinearLayout(MainActivity.this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(ivory);
        root.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        LinearLayout bar = new LinearLayout(MainActivity.this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(ivory);
        bar.setPadding(dp(12), dp(10), dp(12), dp(10));

        Button closeBtn = new Button(MainActivity.this);
        closeBtn.setText("✕ Close");
        closeBtn.setAllCaps(false);
        closeBtn.setTextColor(ink);
        closeBtn.setBackgroundColor(Color.TRANSPARENT);
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);

        final TextView titleView = new TextView(MainActivity.this);
        titleView.setText("Sign in or scroll if needed, then tap Capture");
        titleView.setTextColor(ink);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titleView.setPadding(dp(8), 0, dp(8), 0);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleView.setLayoutParams(titleLp);

        final Button captureBtn = new Button(MainActivity.this);
        captureBtn.setText("✓ Capture Page");
        captureBtn.setAllCaps(false);
        captureBtn.setTextColor(Color.WHITE);
        captureBtn.setBackgroundColor(terracotta);
        captureBtn.setTypeface(null, Typeface.BOLD);
        captureBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        captureBtn.setPadding(dp(14), dp(6), dp(14), dp(6));

        bar.addView(closeBtn);
        bar.addView(titleView);
        bar.addView(captureBtn);

        View divider = new View(MainActivity.this);
        divider.setBackgroundColor(border);
        divider.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));

        final WebView captureWebView = new WebView(MainActivity.this);
        captureWebView.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));
        WebSettings ws = captureWebView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(captureWebView, true);

        captureWebView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                String t = view.getTitle();
                if (t != null && !t.trim().isEmpty()) {
                    titleView.setText(t.trim());
                }
            }
        });
        captureWebView.setWebChromeClient(new WebChromeClient());

        closeBtn.setOnClickListener(v -> {
            if (!delivered[0]) {
                delivered[0] = true;
                try {
                    JSONObject cancelObj = new JSONObject();
                    cancelObj.put("cancelled", true);
                    dispatchCapturedPageToApp(cancelObj.toString());
                } catch (Exception ignored) {}
            }
            dialog.dismiss();
        });

        captureBtn.setOnClickListener(v -> {
            captureBtn.setEnabled(false);
            captureBtn.setText("Capturing…");
            String extractJs = "(function(){"
                + "try{"
                + "document.querySelectorAll('img').forEach(function(img){"
                + "var ds=img.getAttribute('data-src')||img.getAttribute('data-original')||img.getAttribute('data-lazy-src');"
                + "if(ds&&(!img.getAttribute('src')||img.getAttribute('src').indexOf('data:')===0)){img.setAttribute('src',ds);}"
                + "});"
                + "}catch(e){}"
                + "return JSON.stringify({url:location.href,title:document.title||'',html:document.documentElement?document.documentElement.outerHTML:''});"
                + "})()";

            captureWebView.evaluateJavascript(extractJs, rawResult -> {
                delivered[0] = true;
                try {
                    String unwrapped = rawResult;
                    if (unwrapped != null && unwrapped.length() >= 2 && unwrapped.charAt(0) == '"' && unwrapped.charAt(unwrapped.length() - 1) == '"') {
                        unwrapped = new org.json.JSONArray("[" + unwrapped + "]").getString(0);
                    }
                    if (unwrapped != null && unwrapped.startsWith("{")) {
                        dispatchCapturedPageToApp(unwrapped);
                    } else {
                        JSONObject errObj = new JSONObject();
                        errObj.put("error", "Could not read page DOM.");
                        dispatchCapturedPageToApp(errObj.toString());
                    }
                } catch (Exception ex) {
                    try {
                        JSONObject errObj = new JSONObject();
                        errObj.put("error", "Page capture failed.");
                        dispatchCapturedPageToApp(errObj.toString());
                    } catch (Exception ignored) {}
                }
                dialog.dismiss();
            });
        });

        dialog.setOnDismissListener(d -> {
            if (!delivered[0]) {
                delivered[0] = true;
                try {
                    JSONObject cancelObj = new JSONObject();
                    cancelObj.put("cancelled", true);
                    dispatchCapturedPageToApp(cancelObj.toString());
                } catch (Exception ignored) {}
            }
            try { captureWebView.destroy(); } catch (Exception ignored) {}
        });

        root.addView(bar);
        root.addView(divider);
        root.addView(captureWebView);
        dialog.setContentView(root);
        dialog.show();
        captureDialog = dialog;
        captureWebView.loadUrl(targetUrl);
    }

    private class SanchayaAndroidBridge {
        @JavascriptInterface
        public void openExternalUrl(final String url) {
            runOnUiThread(() -> {
                if (url == null || url.isEmpty()) return;
                if (url.startsWith("mailto:") || url.startsWith("https://wa.me/") || url.startsWith("whatsapp:")) {
                    try {
                        Intent appIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        appIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(appIntent);
                        return;
                    } catch (Exception ignored) {}
                }
                try {
                    CustomTabColorSchemeParams colors = new CustomTabColorSchemeParams.Builder()
                        .setToolbarColor(Color.parseColor("#FAF8F3"))
                        .build();
                    CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                        .setDefaultColorSchemeParams(colors)
                        .setShowTitle(true)
                        .build();
                    customTabsIntent.launchUrl(MainActivity.this, Uri.parse(url));
                } catch (Exception e) {
                    try {
                        Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(browserIntent);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void openCaptureBrowser(final String url) {
            runOnUiThread(() -> showCaptureBrowserDialog(url));
        }

        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    if (title != null && !title.isEmpty()) sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                    sendIntent.putExtra(Intent.EXTRA_TEXT, text != null ? text : "");
                    Intent chooser = Intent.createChooser(sendIntent, title != null && !title.isEmpty() ? title : "Share");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void shareFile(final String base64Data, final String fileName, final String mimeType, final String title) {
            runOnUiThread(() -> {
                try {
                    byte[] bytes = Base64.decode(base64Data != null ? base64Data : "", Base64.DEFAULT);
                    File shareDir = new File(getCacheDir(), "shared");
                    if (!shareDir.exists()) shareDir.mkdirs();
                    String safeName = (fileName != null && !fileName.trim().isEmpty())
                        ? fileName.replaceAll("[^A-Za-z0-9._-]", "_")
                        : "sanchaya-share.pdf";
                    File outFile = new File(shareDir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                    String authority = getPackageName() + ".fileprovider";
                    Uri uri = FileProvider.getUriForFile(MainActivity.this, authority, outFile);
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/pdf");
                    sendIntent.putExtra(Intent.EXTRA_STREAM, uri);
                    if (title != null && !title.isEmpty()) sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    Intent chooser = Intent.createChooser(sendIntent, title != null && !title.isEmpty() ? title : "Share Material");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                } catch (Exception ignored) {}
            });
        }
    }

    private JSONObject encodeSharedImageUri(Uri uri, int index) {
        if (uri == null) return null;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            Bitmap rawBmp = BitmapFactory.decodeStream(in);
            if (rawBmp == null) return null;
            int w = rawBmp.getWidth();
            int h = rawBmp.getHeight();
            int maxDim = 1600;
            Bitmap scaled = rawBmp;
            if (w > maxDim || h > maxDim) {
                float ratio = Math.min((float) maxDim / Math.max(1, w), (float) maxDim / Math.max(1, h));
                scaled = Bitmap.createScaledBitmap(rawBmp, Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)), true);
                if (scaled != rawBmp) rawBmp.recycle();
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, 86, baos);
            scaled.recycle();
            String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            JSONObject obj = new JSONObject();
            obj.put("name", "shared-page-" + (index + 1) + ".jpg");
            obj.put("mimeType", "image/jpeg");
            obj.put("dataUrl", "data:image/jpeg;base64," + b64);
            return obj;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void captureIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();

        if (Intent.ACTION_SEND.equals(action) && type != null && type.startsWith("image/")) {
            Uri imgUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            JSONObject enc = encodeSharedImageUri(imgUri, 0);
            if (enc != null) {
                try {
                    JSONArray arr = new JSONArray();
                    arr.put(enc);
                    JSONObject obj = new JSONObject();
                    obj.put("images", arr);
                    String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
                    if (subject != null) obj.put("title", subject.trim());
                    pendingShareJson = obj.toString();
                } catch (Exception ignored) {}
            }
            return;
        }

        if (Intent.ACTION_SEND_MULTIPLE.equals(action) && type != null && type.startsWith("image/")) {
            ArrayList<Uri> uris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (uris != null && !uris.isEmpty()) {
                try {
                    JSONArray arr = new JSONArray();
                    int limit = Math.min(uris.size(), 8);
                    for (int i = 0; i < limit; i++) {
                        JSONObject enc = encodeSharedImageUri(uris.get(i), i);
                        if (enc != null) arr.put(enc);
                    }
                    if (arr.length() > 0) {
                        JSONObject obj = new JSONObject();
                        obj.put("images", arr);
                        pendingShareJson = obj.toString();
                    }
                } catch (Exception ignored) {}
            }
            return;
        }

        if (Intent.ACTION_SEND.equals(action) && type != null && type.startsWith("text/")) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (text != null && !text.trim().isEmpty()) {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("text", text.trim());
                    if (subject != null) obj.put("title", subject.trim());
                    pendingShareJson = obj.toString();
                } catch (Exception ignored) {}
            }
            return;
        }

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
                    } catch (Exception ignored) {}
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
  console.log('Patched MainActivity.java with Chrome Custom Tabs, In-App Capture WebView, WindowInsets & Share Sheet.');
}


// 3b. Ensure FileProvider res/xml/file_paths.xml exposes cache/shared/ for outward OS file sharing
const filePathsXml = path.join('android', 'app', 'src', 'main', 'res', 'xml', 'file_paths.xml');
if (fs.existsSync(filePathsXml)) {
  let xml = fs.readFileSync(filePathsXml, 'utf8');
  if (!xml.includes('shared_cache')) {
    xml = xml.replace('</paths>', '    <cache-path name="shared_cache" path="shared/" />\n</paths>');
    fs.writeFileSync(filePathsXml, xml, 'utf8');
    console.log('Added shared_cache path to res/xml/file_paths.xml for outward OS sharing.');
  }
}

// 4. Copy Sanchaya app icon into Android mipmap resources if available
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
