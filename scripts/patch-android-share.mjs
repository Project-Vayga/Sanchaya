import fs from 'node:fs';
import path from 'node:path';

const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
const javaDir = path.join('android', 'app', 'src', 'main', 'java', 'in', 'sutra', 'vayga', 'sanchaya');
const mainActivityPath = path.join(javaDir, 'MainActivity.java');

// 1. Patch AndroidManifest.xml with ACTION_SEND (text/plain) Share Sheet Intent Filter + RECORD_AUDIO permission for Shruti
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('android.permission.RECORD_AUDIO')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.RECORD_AUDIO" />'
    );
  }

  if (!manifest.includes('android.intent.action.SEND')) {
    const shareIntentFilter = `
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>`;
    manifest = manifest.replace(
      '</intent-filter>',
      '</intent-filter>' + shareIntentFilter
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml with Share Sheet intent & RECORD_AUDIO.');
}

// 2. Patch MainActivity.java to forward shared URLs/text directly into Sanchaya's WebView!
if (fs.existsSync(javaDir)) {
  const mainJava = `package in.sutra.vayga.sanchaya;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private String pendingShareJson = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        captureShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureShareIntent(intent);
        dispatchPendingShare();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (pendingShareJson != null) {
            getWindow().getDecorView().postDelayed(this::dispatchPendingShare, 650);
        }
    }

    private void captureShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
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
        }
    }

    private void dispatchPendingShare() {
        if (pendingShareJson == null || this.bridge == null) return;
        WebView wv = this.bridge.getWebView();
        if (wv == null) return;
        final String payload = pendingShareJson;
        pendingShareJson = null;
        wv.post(() -> {
            String js = "window.__SANCHAYA_PENDING_SHARE__ = " + payload + ";"
                + "window.dispatchEvent(new CustomEvent('sanchaya-android-share', { detail: " + payload + " }));";
            wv.evaluateJavascript(js, null);
        });
    }
}
`;
  fs.writeFileSync(mainActivityPath, mainJava, 'utf8');
  console.log('Patched MainActivity.java with native Share Sheet bridge.');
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
