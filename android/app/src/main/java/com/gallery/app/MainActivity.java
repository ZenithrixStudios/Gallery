package com.gallery.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int CAMERA_REQUEST = 1002;
    private static final String START_URL = "https://appassets.androidplatform.net/assets/www/index.html";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraOutputUri;

    /* Native share state (bridge calls arrive on a WebView background thread). */
    private final ArrayList<Uri> shareUris = new ArrayList<>();
    private final ArrayList<String> shareTypes = new ArrayList<>();
    private File shareDir;
    private FileOutputStream shareStream;
    private File currentShareFile;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#121212"));
        window.setNavigationBarColor(Color.parseColor("#121212"));

        shareDir = new File(getCacheDir(), "share");

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#121212"));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                if (params.isCaptureEnabled() && launchCamera()) {
                    return true;
                }
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "image/*", "video/*" });
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Select photos or videos"), FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        webView.addJavascriptInterface(new ShareBridge(), "AndroidGallery");

        setContentView(webView);
        if (savedInstanceState == null) {
            webView.loadUrl(START_URL);
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Real Android share sheet bridge                                     */
    /* ------------------------------------------------------------------ */
    public class ShareBridge {
        private void closeStream() {
            if (shareStream != null) {
                try { shareStream.close(); } catch (Exception ignored) {}
                shareStream = null;
            }
        }

        private void deleteRecursively(File f) {
            if (f == null || !f.exists()) return;
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) deleteRecursively(k);
            }
            f.delete();
        }

        private String safeName(String name) {
            String n = (name == null || name.trim().isEmpty()) ? "file" : name.trim();
            n = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
            if (n.equals(".") || n.equals("..")) n = "file";
            return n;
        }

        private File uniqueFile(String name) {
            File f = new File(shareDir, name);
            if (!f.exists()) return f;
            int dot = name.lastIndexOf('.');
            String base = dot > 0 ? name.substring(0, dot) : name;
            String ext = dot > 0 ? name.substring(dot) : "";
            for (int i = 1; i < 10000; i++) {
                f = new File(shareDir, base + " (" + i + ")" + ext);
                if (!f.exists()) return f;
            }
            return new File(shareDir, System.currentTimeMillis() + "_" + name);
        }

        @JavascriptInterface
        public void beginShare() {
            closeStream();
            shareUris.clear();
            shareTypes.clear();
            deleteRecursively(shareDir);
            shareDir.mkdirs();
        }

        @JavascriptInterface
        public boolean beginFile(String name, String mime) {
            try {
                closeStream();
                if (shareDir == null) shareDir = new File(getCacheDir(), "share");
                if (!shareDir.exists()) shareDir.mkdirs();
                currentShareFile = uniqueFile(safeName(name));
                shareStream = new FileOutputStream(currentShareFile);
                return true;
            } catch (Exception e) {
                currentShareFile = null;
                return false;
            }
        }

        @JavascriptInterface
        public boolean appendChunk(String base64) {
            if (shareStream == null) return false;
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                shareStream.write(data);
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean finishFile(String mime) {
            try {
                if (shareStream == null || currentShareFile == null) return false;
                shareStream.flush();
                shareStream.close();
                shareStream = null;
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", currentShareFile);
                shareUris.add(uri);
                shareTypes.add((mime == null || mime.isEmpty()) ? "application/octet-stream" : mime);
                currentShareFile = null;
                return true;
            } catch (Exception e) {
                closeStream();
                currentShareFile = null;
                return false;
            }
        }

        @JavascriptInterface
        public void launchShare(final String title) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launchShareSheet(title);
                }
            });
        }
    }

    private void launchShareSheet(String title) {
        try {
            if (shareUris.isEmpty()) {
                Toast.makeText(this, "Nothing to share", Toast.LENGTH_SHORT).show();
                return;
            }
            Intent send = new Intent();
            if (shareUris.size() == 1) {
                send.setAction(Intent.ACTION_SEND);
                send.putExtra(Intent.EXTRA_STREAM, shareUris.get(0));
                send.setType(shareTypes.get(0));
            } else {
                send.setAction(Intent.ACTION_SEND_MULTIPLE);
                send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, shareUris);
                String first = shareTypes.get(0);
                boolean same = true;
                for (String t : shareTypes) {
                    if (!first.equals(t)) { same = false; break; }
                }
                send.setType(same ? first : "*/*");
            }
            if (title != null && !title.isEmpty()) {
                send.putExtra(Intent.EXTRA_SUBJECT, title);
                send.putExtra(Intent.EXTRA_TITLE, title);
            }
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ClipData clip = ClipData.newUri(getContentResolver(), "Gallery", shareUris.get(0));
            for (int i = 1; i < shareUris.size(); i++) {
                clip.addItem(new ClipData.Item(shareUris.get(i)));
            }
            send.setClipData(clip);
            Intent chooser = Intent.createChooser(send, "Share via");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(chooser);
        } catch (Exception e) {
            Toast.makeText(this, "Could not open share sheet", Toast.LENGTH_SHORT).show();
        }
    }

    private boolean launchCamera() {
        try {
            if (shareDir == null) shareDir = new File(getCacheDir(), "share");
            if (!shareDir.exists()) shareDir.mkdirs();
            File out = File.createTempFile("camera_", ".jpg", shareDir);
            cameraOutputUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", out);
            Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            capture.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutputUri);
            capture.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(capture, CAMERA_REQUEST);
            return true;
        } catch (Exception e) {
            cameraOutputUri = null;
            return false;
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == CAMERA_REQUEST) {
            Uri out = resultCode == RESULT_OK ? cameraOutputUri : null;
            cameraOutputUri = null;
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(out != null ? new Uri[] { out } : null);
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    ArrayList<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < count; i++) {
                        Uri uri = data.getClipData().getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                    if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript("(window.__galleryBack && window.__galleryBack()) ? 'handled' : 'pass'", value -> {
            if (value != null && value.contains("handled")) return;
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return;
            }
            finish();
        });
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
