package com.gallery.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import android.util.Size;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int CAMERA_REQUEST = 1002;
    private static final int REQUEST_MEDIA = 1003;
    private static final int REQUEST_DELETE_MEDIA = 1004;
    private static final String START_URL = "https://appassets.androidplatform.net/assets/www/index.html";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraOutputUri;
    private final ArrayList<String> pendingDeleteKeys = new ArrayList<>();
    private static final Pattern DEVICE_KEY = Pattern.compile("^dev:(image|video):(\\d+)$");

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
        /* App assets come from the APK itself, so never let the HTTP cache serve a stale app.js/app.css after an update. */
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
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
                Uri url = request.getUrl();
                if (url != null && url.getPath() != null && url.getPath().startsWith("/__native/")) {
                    WebResourceResponse nativeRes = serveNativeMedia(url, request);
                    if (nativeRes != null) return nativeRes;
                }
                return assetLoader.shouldInterceptRequest(url);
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
        webView.addJavascriptInterface(new NativeMediaBridge(), "NativeMedia");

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

        /** Adds a MediaStore content:// URI (no copying) to the pending share set. */
        @JavascriptInterface
        public boolean addMediaUri(String kind, String idStr, String mime) {
            try {
                long id = Long.parseLong(idStr);
                boolean isVideo = "video".equals(kind);
                Uri uri = ContentUris.withAppendedId(
                        isVideo ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
                String type = (mime == null || mime.isEmpty()) ? getContentResolver().getType(uri) : mime;
                if (type == null || type.isEmpty()) type = isVideo ? "video/mp4" : "image/jpeg";
                synchronized (this) {
                    shareUris.add(uri);
                    shareTypes.add(type);
                }
                return true;
            } catch (Exception e) {
                return false;
            }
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
        if (requestCode == REQUEST_DELETE_MEDIA) {
            boolean ok = resultCode == RESULT_OK;
            ArrayList<String> keys = new ArrayList<>(pendingDeleteKeys);
            pendingDeleteKeys.clear();
            notifyNativeDelete(ok, keys);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onResume() {
        super.onResume();
        /* Lets the app refresh device media after returning from system settings or a permission dialog. */
        if (webView != null) {
            webView.post(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) {
                        webView.evaluateJavascript("window.__galleryMediaResume && window.__galleryMediaResume()", null);
                    }
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_MEDIA) {
            final String state = mediaAccessState();
            webView.post(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) {
                        webView.evaluateJavascript("window.__galleryMediaAccess && window.__galleryMediaAccess('" + state + "')", null);
                    }
                }
            });
        }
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

    /* ------------------------------------------------------------------ */
    /* Device media bridge: permissions, MediaStore listing, delete        */
    /* ------------------------------------------------------------------ */
    private boolean hasPerm(String perm) {
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private String mediaAccessState() {
        if (Build.VERSION.SDK_INT >= 33) {
            boolean img = hasPerm(Manifest.permission.READ_MEDIA_IMAGES);
            boolean vid = hasPerm(Manifest.permission.READ_MEDIA_VIDEO);
            if (img && vid) return "full";
            if (img || vid) return "partial";
            if (Build.VERSION.SDK_INT >= 34 && hasPerm("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return "partial";
            return "none";
        }
        return hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE) ? "full" : "none";
    }

    private void requestMediaPermissions() {
        if ("full".equals(mediaAccessState())) {
            if (webView != null) webView.evaluateJavascript("window.__galleryMediaAccess && window.__galleryMediaAccess('full')", null);
            return;
        }
        ArrayList<String> perms = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33) {
            perms.add(Manifest.permission.READ_MEDIA_IMAGES);
            perms.add(Manifest.permission.READ_MEDIA_VIDEO);
            if (Build.VERSION.SDK_INT >= 34) perms.add("android.permission.READ_MEDIA_VISUAL_USER_SELECTED");
        } else {
            perms.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            if (Build.VERSION.SDK_INT < 30) perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        }
        try {
            requestPermissions(perms.toArray(new String[0]), REQUEST_MEDIA);
        } catch (Exception e) {
            final String state = mediaAccessState();
            if (webView != null) webView.evaluateJavascript("window.__galleryMediaAccess && window.__galleryMediaAccess('" + state + "')", null);
        }
    }

    private void queryMedia(Uri collection, boolean images, JSONArray out) {
        boolean modern = Build.VERSION.SDK_INT >= 29;
        ArrayList<String> colList = new ArrayList<>();
        colList.add("_id");
        colList.add("_display_name");
        colList.add("mime_type");
        colList.add("_size");
        colList.add("date_modified");
        colList.add("date_added");
        colList.add("width");
        colList.add("height");
        if (modern) {
            colList.add("bucket_display_name");
            colList.add("relative_path");
        } else {
            colList.add("_data");
        }
        if (!images) colList.add("duration");
        Cursor c = null;
        try {
            c = getContentResolver().query(collection, colList.toArray(new String[0]), null, null, "date_modified DESC");
            if (c == null) return;
            int iId = c.getColumnIndex("_id");
            int iName = c.getColumnIndex("_display_name");
            int iMime = c.getColumnIndex("mime_type");
            int iSize = c.getColumnIndex("_size");
            int iMod = c.getColumnIndex("date_modified");
            int iAdd = c.getColumnIndex("date_added");
            int iWidth = c.getColumnIndex("width");
            int iHeight = c.getColumnIndex("height");
            int iBucket = c.getColumnIndex(modern ? "bucket_display_name" : "_data");
            int iPath = modern ? c.getColumnIndex("relative_path") : iBucket;
            int iDur = images ? -1 : c.getColumnIndex("duration");
            while (c.moveToNext()) {
                try {
                    long id = c.getLong(iId);
                    String kind = images ? "image" : "video";
                    String name = iName >= 0 ? c.getString(iName) : null;
                    if (name == null || name.isEmpty()) name = (images ? "IMG_" : "VID_") + id + (images ? ".jpg" : ".mp4");
                    String mime = iMime >= 0 ? c.getString(iMime) : null;
                    if (mime == null || mime.isEmpty()) mime = images ? "image/jpeg" : "video/mp4";
                    long size = iSize >= 0 ? c.getLong(iSize) : 0;
                    long mod = iMod >= 0 ? c.getLong(iMod) : 0;
                    long add = iAdd >= 0 ? c.getLong(iAdd) : 0;
                    String path = iPath >= 0 ? c.getString(iPath) : null;
                    String album = null;
                    if (iBucket >= 0) {
                        String raw = c.getString(iBucket);
                        if (modern) {
                            album = raw;
                        } else if (raw != null && !raw.isEmpty()) {
                            File parent = new File(raw).getParentFile();
                            if (parent != null) album = parent.getName();
                        }
                    }
                    if (album == null || album.trim().isEmpty()) album = images ? "Pictures" : "Videos";
                    int w = iWidth >= 0 ? c.getInt(iWidth) : 0;
                    int h = iHeight >= 0 ? c.getInt(iHeight) : 0;
                    double dur = 0;
                    if (iDur >= 0 && !c.isNull(iDur)) dur = c.getLong(iDur) / 1000.0;
                    JSONObject o = new JSONObject();
                    o.put("id", id);
                    o.put("kind", kind);
                    o.put("name", name);
                    o.put("mime", mime);
                    o.put("size", size);
                    o.put("date", (mod > 0 ? mod : add) * 1000L);
                    o.put("added", add * 1000L);
                    o.put("album", album);
                    o.put("path", path == null ? "" : path);
                    o.put("width", w);
                    o.put("height", h);
                    o.put("duration", dur);
                    out.put(o);
                } catch (Exception ignored) {}
            }
        } catch (Throwable ignored) {
            /* permission revoked or provider unavailable */
        } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) {} }
        }
    }

    private String collectDeviceMedia() {
        JSONArray out = new JSONArray();
        if ("none".equals(mediaAccessState())) return out.toString();
        queryMedia(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, out);
        queryMedia(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, false, out);
        return out.toString();
    }

    private void startDeleteMedia(String keysJson) {
        ArrayList<String> keys = new ArrayList<>();
        ArrayList<Uri> uris = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(keysJson == null ? "[]" : keysJson);
            for (int i = 0; i < arr.length(); i++) {
                String key = arr.optString(i, "");
                Matcher m = DEVICE_KEY.matcher(key);
                if (!m.matches()) continue;
                long id;
                try { id = Long.parseLong(m.group(2)); } catch (Exception e) { continue; }
                boolean isVideo = "video".equals(m.group(1));
                Uri uri = ContentUris.withAppendedId(
                        isVideo ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
                keys.add(key);
                uris.add(uri);
            }
        } catch (Exception ignored) {}
        if (uris.isEmpty()) { notifyNativeDelete(false, new ArrayList<String>()); return; }
        pendingDeleteKeys.clear();
        pendingDeleteKeys.addAll(keys);
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                PendingIntent pi = MediaStore.createDeleteRequest(getContentResolver(), uris);
                startIntentSenderForResult(pi.getIntentSender(), REQUEST_DELETE_MEDIA, null, 0, 0, 0);
            } catch (Exception e) {
                pendingDeleteKeys.clear();
                notifyNativeDelete(false, new ArrayList<String>());
            }
            return;
        }
        /* Android 7–10: remove directly (with legacy storage + WRITE permission granted at request time). */
        final ArrayList<Uri> targets = new ArrayList<>(uris);
        final ArrayList<String> keySnapshot = new ArrayList<>(keys);
        new Thread(new Runnable() {
            @Override
            public void run() {
                ArrayList<String> deleted = new ArrayList<>();
                for (int i = 0; i < targets.size(); i++) {
                    try {
                        int n = getContentResolver().delete(targets.get(i), null, null);
                        if (n > 0 && i < keySnapshot.size()) deleted.add(keySnapshot.get(i));
                    } catch (Exception ignored) {}
                }
                notifyNativeDelete(!deleted.isEmpty(), deleted);
            }
        }).start();
    }

    private void notifyNativeDelete(final boolean ok, final ArrayList<String> keys) {
        final JSONArray arr = new JSONArray();
        if (ok && keys != null) {
            for (String k : keys) { if (k != null && !k.isEmpty()) arr.put(k); }
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript("window.__galleryNativeDelete && window.__galleryNativeDelete(" + (ok ? "true" : "false") + ", " + arr.toString() + ")", null);
                }
            }
        });
    }

    private static void deleteDir(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteDir(k);
        }
        f.delete();
    }

    public class NativeMediaBridge {
        @JavascriptInterface
        public String getAccess() {
            return mediaAccessState();
        }

        @JavascriptInterface
        public void requestAccess() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestMediaPermissions();
                }
            });
        }

        @JavascriptInterface
        public String listMedia() {
            try {
                return collectDeviceMedia();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public void deleteMedia(final String keysJson) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startDeleteMedia(keysJson);
                }
            });
        }

        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void clearThumbCache() {
            deleteDir(new File(getCacheDir(), "native-thumbs"));
        }
    }

    /* ------------------------------------------------------------------ */
    /* Native media streaming: /__native/thumb|full/image|video/<id>       */
    /* ------------------------------------------------------------------ */
    private static WebResourceResponse nativeError(int status, String message) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        try {
            return new WebResourceResponse("text/plain", "utf-8", status, message, headers,
                    new ByteArrayInputStream(message.getBytes("UTF-8")));
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        }
    }

    private WebResourceResponse serveNativeMedia(Uri url, WebResourceRequest request) {
        String path = url.getPath();
        if (path == null || !path.startsWith("/__native/")) return null;
        String[] parts = path.substring("/__native/".length()).split("/");
        if (parts.length < 3) return nativeError(404, "Not found");
        String variant = parts[0];
        String kind = parts[1];
        if (!("image".equals(kind) || "video".equals(kind))) return nativeError(400, "Bad request");
        long id;
        try { id = Long.parseLong(parts[2]); } catch (Exception e) { return nativeError(400, "Bad request"); }
        boolean isVideo = "video".equals(kind);
        Uri contentUri = ContentUris.withAppendedId(
                isVideo ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
        if ("thumb".equals(variant)) return serveThumb(contentUri, isVideo, id);
        if ("full".equals(variant)) return serveFull(contentUri, isVideo, id, request);
        return nativeError(404, "Not found");
    }

    @SuppressWarnings("deprecation")
    private WebResourceResponse serveThumb(Uri contentUri, boolean isVideo, long id) {
        try {
            File dir = new File(getCacheDir(), "native-thumbs");
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, (isVideo ? "v_" : "i_") + id + ".jpg");
            if (!out.exists() || out.length() == 0) {
                Bitmap bmp = null;
                if (Build.VERSION.SDK_INT >= 29) {
                    try { bmp = getContentResolver().loadThumbnail(contentUri, new Size(512, 512), null); } catch (Throwable ignored) {}
                }
                if (bmp == null) {
                    try {
                        bmp = isVideo
                                ? MediaStore.Video.Thumbnails.getThumbnail(getContentResolver(), id, MediaStore.Video.Thumbnails.MINI_KIND, null)
                                : MediaStore.Images.Thumbnails.getThumbnail(getContentResolver(), id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                    } catch (Throwable ignored) {}
                }
                if (bmp == null) return nativeError(404, "No thumbnail");
                File tmp = new File(dir, out.getName() + "." + System.nanoTime() + ".tmp");
                FileOutputStream fos = new FileOutputStream(tmp);
                try {
                    bmp.compress(Bitmap.CompressFormat.JPEG, 84, fos);
                    fos.flush();
                } finally {
                    try { fos.close(); } catch (Exception ignored) {}
                    try { bmp.recycle(); } catch (Exception ignored) {}
                }
                if (!tmp.renameTo(out)) {
                    tmp.delete();
                    if (!out.exists()) return nativeError(500, "Cache error");
                }
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Content-Length", String.valueOf(out.length()));
            headers.put("Cache-Control", "public, max-age=604800");
            return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new FileInputStream(out));
        } catch (SecurityException se) {
            return nativeError(403, "No access");
        } catch (Throwable t) {
            return nativeError(404, "Not available");
        }
    }

    private static long[] parseRange(String range, long total) {
        try {
            String r = range.trim();
            if (!r.startsWith("bytes=")) return null;
            r = r.substring(6).trim();
            int comma = r.indexOf(',');
            if (comma >= 0) r = r.substring(0, comma);
            int dash = r.indexOf('-');
            if (dash < 0) return null;
            String a = r.substring(0, dash).trim();
            String b = r.substring(dash + 1).trim();
            long start, end;
            if (a.isEmpty()) {
                long suffix = Long.parseLong(b);
                if (suffix <= 0) return null;
                start = Math.max(0, total - suffix);
                end = total - 1;
            } else {
                start = Long.parseLong(a);
                end = b.isEmpty() ? total - 1 : Long.parseLong(b);
            }
            if (start < 0 || start >= total || end < start) return null;
            if (end >= total) end = total - 1;
            return new long[] { start, end };
        } catch (Exception e) {
            return null;
        }
    }

    private WebResourceResponse serveFull(Uri contentUri, boolean isVideo, long id, WebResourceRequest request) {
        ParcelFileDescriptor pfd = null;
        try {
            ContentResolver cr = getContentResolver();
            String mime = cr.getType(contentUri);
            if (mime == null || mime.isEmpty()) mime = isVideo ? "video/mp4" : "image/jpeg";
            String range = null;
            Map<String, String> reqHeaders = request.getRequestHeaders();
            if (reqHeaders != null) {
                range = reqHeaders.get("Range");
                if (range == null) range = reqHeaders.get("range");
            }
            pfd = cr.openFileDescriptor(contentUri, "r");
            if (pfd == null) return nativeError(404, "Not found");
            long total = pfd.getStatSize();
            long start = 0, end = total > 0 ? total - 1 : -1;
            int status = 200;
            if (range != null && total > 0) {
                long[] r = parseRange(range, total);
                if (r == null) {
                    try { pfd.close(); } catch (Exception ignored) {}
                    return nativeError(416, "Range not satisfiable");
                }
                start = r[0];
                end = r[1];
                status = 206;
            }
            boolean seeked = false;
            if (start > 0) {
                try {
                    Os.lseek(pfd.getFileDescriptor(), start, OsConstants.SEEK_SET);
                    seeked = true;
                } catch (Throwable ignored) {}
            }
            FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
            if (start > 0 && !seeked) {
                long toSkip = start;
                while (toSkip > 0) {
                    long skipped = fis.skip(toSkip);
                    if (skipped <= 0) break;
                    toSkip -= skipped;
                }
            }
            long length = end >= start ? (end - start + 1) : -1;
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Cache-Control", "no-cache");
            if (total > 0) {
                headers.put("Content-Length", String.valueOf(length >= 0 ? length : total));
                if (status == 206) headers.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            }
            InputStream body = length >= 0 ? new BoundedStream(fis, pfd, length) : new PfdClosingStream(fis, pfd);
            WebResourceResponse res = new WebResourceResponse(mime, null, status, status == 206 ? "Partial Content" : "OK", headers, body);
            pfd = null; /* ownership moved to the stream */
            return res;
        } catch (SecurityException se) {
            if (pfd != null) { try { pfd.close(); } catch (Exception ignored) {} }
            return nativeError(403, "No access");
        } catch (Throwable t) {
            if (pfd != null) { try { pfd.close(); } catch (Exception ignored) {} }
            return nativeError(404, "Not available");
        }
    }

    private static class BoundedStream extends FilterInputStream {
        private long remaining;
        private final ParcelFileDescriptor pfd;

        BoundedStream(InputStream in, ParcelFileDescriptor pfd, long length) {
            super(in);
            this.pfd = pfd;
            this.remaining = length;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = super.read();
            if (b >= 0) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            if (len > remaining) len = (int) remaining;
            int n = super.read(b, off, len);
            if (n > 0) remaining -= n;
            return n;
        }

        @Override
        public void close() throws IOException {
            try { super.close(); } catch (IOException ignored) {}
            try { pfd.close(); } catch (Exception ignored) {}
        }
    }

    private static class PfdClosingStream extends FilterInputStream {
        private final ParcelFileDescriptor pfd;

        PfdClosingStream(InputStream in, ParcelFileDescriptor pfd) {
            super(in);
            this.pfd = pfd;
        }

        @Override
        public void close() throws IOException {
            try { super.close(); } catch (IOException ignored) {}
            try { pfd.close(); } catch (Exception ignored) {}
        }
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
