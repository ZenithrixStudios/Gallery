package com.gallery.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * Decodes image formats that the Android WebView cannot display.
 *
 * Order: Android's own codecs first for HEIC/HEIF/AVIF (fast, hardware where
 * available), then the Rust decoders (HEIC, AVIF, RAW, JPEG XL, PSD, WBMP,
 * TIFF, TGA, QOI, EXR, HDR, PNM, Farbfeld).
 */
final class RustDecoder {
    private static boolean loaded = false;
    private static boolean nativeOk = false;

    private static native byte[] nativeDecodeImage(byte[] data, String name, int maxDim, int[] outDims);
    private static native boolean nativeIsAvailable();
    private static native boolean nativeTranscodeMpeg1(byte[] data, String outPath);
    private static native byte[] nativeMpeg1FirstFrame(byte[] data, int maxDim, int[] outDims);

    private RustDecoder() {}

    static synchronized boolean available() {
        if (!loaded) {
            loaded = true;
            try {
                System.loadLibrary("gallery_decoder");
                nativeOk = nativeIsAvailable();
            } catch (Throwable t) {
                nativeOk = false;
            }
        }
        return nativeOk;
    }

    /** Returns a software bitmap scaled so the longest side fits maxDim, or null. */
    static Bitmap decode(byte[] data, String name, int maxDim) {
        if (data == null || data.length == 0) return null;
        if (maxDim <= 0) maxDim = 2048;
        String lower = name == null ? "" : name.toLowerCase();
        boolean heif = lower.endsWith(".heic") || lower.endsWith(".heif") || lower.endsWith(".avif");
        Bitmap bmp = null;
        if (heif) bmp = decodePlatform(data, maxDim);
        if (bmp == null && available()) bmp = decodeNative(data, name, maxDim);
        if (bmp == null) bmp = decodePlatform(data, maxDim);
        if (bmp != null) bmp = scaleDown(bmp, maxDim);
        return bmp;
    }

    private static Bitmap decodeNative(byte[] data, String name, int maxDim) {
        try {
            int[] dims = new int[2];
            byte[] rgba = nativeDecodeImage(data, name == null ? "" : name, maxDim, dims);
            int w = dims[0], h = dims[1];
            if (rgba == null || w <= 0 || h <= 0) return null;
            if ((long) w * (long) h * 4L != rgba.length) return null;
            Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            bmp.copyPixelsFromBuffer(ByteBuffer.wrap(rgba));
            return bmp;
        } catch (Throwable t) {
            return null;
        }
    }

    /** Decodes with Android's own image codecs only (no native library). */
    static Bitmap decodeWithPlatform(byte[] data, int maxDim) {
        if (data == null || data.length == 0) return null;
        if (maxDim <= 0) maxDim = 2048;
        Bitmap bmp = decodePlatform(data, maxDim);
        if (bmp != null) bmp = scaleDown(bmp, maxDim);
        return bmp;
    }

    private static Bitmap decodePlatform(byte[] data, int maxDim) {
        if (Build.VERSION.SDK_INT >= 28) {
            try {
                ImageDecoder.Source src = ImageDecoder.createSource(ByteBuffer.wrap(data));
                Bitmap bmp = ImageDecoder.decodeBitmap(src, (decoder, info, source) -> {
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    int w = info.getSize().getWidth();
                    int h = info.getSize().getHeight();
                    if (w > 0 && h > 0 && Math.max(w, h) > maxDim) {
                        float s = maxDim / (float) Math.max(w, h);
                        decoder.setTargetSize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
                    }
                });
                if (bmp != null) return bmp;
            } catch (Throwable ignored) {
                /* format not supported by the platform decoder, e.g. HEIC on old builds */
            }
        }
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
            int sample = 1;
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            while (longest / (sample * 2) >= maxDim) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            opts.inSampleSize = sample;
            return BitmapFactory.decodeByteArray(data, 0, data.length, opts);
        } catch (Throwable t) {
            return null;
        }
    }

    private static Bitmap scaleDown(Bitmap bmp, int maxDim) {
        try {
            int w = bmp.getWidth(), h = bmp.getHeight();
            int longest = Math.max(w, h);
            if (longest <= maxDim || longest <= 0) return bmp;
            float s = maxDim / (float) longest;
            int nw = Math.max(1, Math.round(w * s));
            int nh = Math.max(1, Math.round(h * s));
            Bitmap out = Bitmap.createScaledBitmap(bmp, nw, nh, true);
            if (out != bmp) bmp.recycle();
            return out;
        } catch (Throwable t) {
            return bmp;
        }
    }

    /** Transcodes an MPEG-1 program stream to an H.264 + AAC MP4 file. */
    static boolean transcodeMpeg1(byte[] data, String outPath) {
        if (data == null || data.length == 0 || outPath == null || !available()) return false;
        try {
            return nativeTranscodeMpeg1(data, outPath);
        } catch (Throwable t) {
            return false;
        }
    }

    /** Decodes the first video frame of an MPEG-1 file for the grid thumbnail. */
    static Bitmap mpeg1FirstFrame(byte[] data, int maxDim) {
        if (data == null || data.length == 0 || !available()) return null;
        try {
            int[] dims = new int[2];
            byte[] rgba = nativeMpeg1FirstFrame(data, Math.max(64, Math.min(maxDim, 1024)), dims);
            int w = dims[0], h = dims[1];
            if (rgba == null || w <= 0 || h <= 0 || (long) w * (long) h * 4L != rgba.length) return null;
            Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            bmp.copyPixelsFromBuffer(ByteBuffer.wrap(rgba));
            return bmp;
        } catch (Throwable t) {
            return null;
        }
    }

    static byte[] toJpeg(Bitmap bmp, int quality) {
        if (bmp == null) return null;
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (!bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)) return null;
            return out.toByteArray();
        } catch (Throwable t) {
            return null;
        }
    }
}
