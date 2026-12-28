//! JNI entry points used by `RustDecoder.java`.

use jni::objects::{JByteArray, JClass, JIntArray, JString};
use jni::sys::{jboolean, jbyteArray, jint, jintArray};
use jni::JNIEnv;

fn jstring_to_string(env: &mut JNIEnv, s: &JString) -> Option<String> {
    env.get_string(s).ok().map(|v| v.into())
}

fn rgba_to_java<'local>(
    env: &mut JNIEnv<'local>,
    out_dims: &JIntArray<'local>,
    decoded: crate::decode::Decoded,
) -> jbyteArray {
    let dims = [decoded.width as jint, decoded.height as jint];
    if env.set_int_array_region(out_dims, 0, &dims).is_err() {
        return std::ptr::null_mut();
    }
    match env.byte_array_from_slice(&decoded.rgba) {
        Ok(arr) => arr.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

/// `static native byte[] nativeDecodeImage(byte[] data, String name, int maxDim, int[] outDims)`
#[no_mangle]
pub extern "system" fn Java_com_gallery_app_RustDecoder_nativeDecodeImage<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    data: JByteArray<'local>,
    name: JString<'local>,
    max_dim: jint,
    out_dims: JIntArray<'local>,
) -> jbyteArray {
    let bytes = match env.convert_byte_array(&data) {
        Ok(b) => b,
        Err(_) => return std::ptr::null_mut(),
    };
    let file_name = jstring_to_string(&mut env, &name).unwrap_or_default();
    let max = max_dim.clamp(16, 8192) as u32;
    let decoded = match std::panic::catch_unwind(|| crate::decode::decode_image(&bytes, &file_name, max)) {
        Ok(Some(d)) => d,
        _ => return std::ptr::null_mut(),
    };
    rgba_to_java(&mut env, &out_dims, decoded)
}

/// `static native byte[] nativeMpeg1FirstFrame(byte[] data, int maxDim, int[] outDims)`
#[no_mangle]
pub extern "system" fn Java_com_gallery_app_RustDecoder_nativeMpeg1FirstFrame<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    data: JByteArray<'local>,
    max_dim: jint,
    out_dims: JIntArray<'local>,
) -> jbyteArray {
    let bytes = match env.convert_byte_array(&data) {
        Ok(b) => b,
        Err(_) => return std::ptr::null_mut(),
    };
    let max = max_dim.clamp(16, 4096) as u32;
    let decoded = match std::panic::catch_unwind(|| crate::mpeg::mpeg1_first_frame(&bytes, max)) {
        Ok(Some(d)) => d,
        _ => return std::ptr::null_mut(),
    };
    rgba_to_java(&mut env, &out_dims, decoded)
}

/// `static native boolean nativeTranscodeMpeg1(byte[] data, String outPath)`
#[no_mangle]
pub extern "system" fn Java_com_gallery_app_RustDecoder_nativeTranscodeMpeg1<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    data: JByteArray<'local>,
    out_path: JString<'local>,
) -> jboolean {
    let bytes = match env.convert_byte_array(&data) {
        Ok(b) => b,
        Err(_) => return jni::sys::JNI_FALSE,
    };
    let path = match jstring_to_string(&mut env, &out_path) {
        Some(p) => p,
        None => return jni::sys::JNI_FALSE,
    };
    match std::panic::catch_unwind(|| crate::mpeg::transcode_mpeg1(&bytes, &path)) {
        Ok(Ok(())) => jni::sys::JNI_TRUE,
        _ => jni::sys::JNI_FALSE,
    }
}

/// `static native boolean nativeIsAvailable()`
#[no_mangle]
pub extern "system" fn Java_com_gallery_app_RustDecoder_nativeIsAvailable<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
) -> jboolean {
    jni::sys::JNI_TRUE
}
