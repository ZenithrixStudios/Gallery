//! Native decoder library for Gallery.
//!
//! Decodes formats that the Android WebView cannot show: HEIC/HEIF, AVIF, RAW,
//! JPEG XL, PSD, WBMP, TIFF, TGA, QOI, EXR, HDR, PNM and Farbfeld.
//! Output is always 8-bit RGBA, scaled down so the longest side fits `max_dim`.
//! Also transcodes MPEG-1 video (.mpg/.mpeg) to H.264 + AAC MP4.

pub mod decode;
pub mod mpeg;

use decode::{decode_image, Decoded};

#[cfg(target_os = "android")]
mod jni_bridge;

/// Decode `data` and return RGBA pixels scaled to `max_dim`.
pub fn decode_to_rgba(data: &[u8], name: &str, max_dim: u32) -> Option<Decoded> {
    decode_image(data, name, max_dim.clamp(16, 8192))
}
