//! Format sniffing and decoding to RGBA8.

use image::{DynamicImage, ImageFormat, ImageReader, RgbaImage};
use std::io::Cursor;

pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

fn ext_of(name: &str) -> String {
    let name = name.rsplit('/').next().unwrap_or(name);
    match name.rsplit_once('.') {
        Some((_, ext)) => ext.to_ascii_lowercase(),
        None => String::new(),
    }
}

fn is_heif(data: &[u8]) -> bool {
    data.len() >= 12 && &data[4..8] == b"ftyp"
}

fn is_jxl(data: &[u8]) -> bool {
    (data.len() >= 2 && data[0] == 0xFF && data[1] == 0x0A)
        || (data.len() >= 12 && &data[4..8] == b"JXL ")
}

fn is_psd(data: &[u8]) -> bool {
    data.len() >= 4 && &data[0..4] == b"8BPS"
}

/// Scale an RGBA image so the longest side is at most `max_dim`.
pub(crate) fn fit_rgba(width: u32, height: u32, rgba: Vec<u8>, max_dim: u32) -> Option<Decoded> {
    if width == 0 || height == 0 {
        return None;
    }
    let longest = width.max(height);
    if longest <= max_dim {
        return Some(Decoded { width, height, rgba });
    }
    let img = RgbaImage::from_raw(width, height, rgba)?;
    let scale = max_dim as f64 / longest as f64;
    let nw = ((width as f64 * scale).round() as u32).max(1);
    let nh = ((height as f64 * scale).round() as u32).max(1);
    let out = image::imageops::thumbnail(&img, nw, nh);
    Some(Decoded {
        width: out.width(),
        height: out.height(),
        rgba: out.into_raw(),
    })
}

fn from_dynamic(img: DynamicImage, max_dim: u32) -> Option<Decoded> {
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    fit_rgba(w, h, rgba.into_raw(), max_dim)
}

fn decode_with_image(data: &[u8], forced: Option<ImageFormat>, max_dim: u32) -> Option<Decoded> {
    let mut reader = ImageReader::new(Cursor::new(data));
    if let Some(fmt) = forced {
        reader.set_format(fmt);
    } else {
        reader = reader.with_guessed_format().ok()?;
    }
    let img = reader.decode().ok()?;
    from_dynamic(img, max_dim)
}

fn decode_raw(data: &[u8], max_dim: u32) -> Option<Decoded> {
    use flashraw::{Backend, DecodeOptions, FlashRaw, OutputFormat};
    let raw = FlashRaw::open(data).ok()?;
    let opts = DecodeOptions {
        backend: Backend::Auto,
        ..DecodeOptions::new(OutputFormat::Rgba8)
    };
    let frame = raw.decode(opts).ok()?;
    let px = frame.as_u8()?;
    fit_rgba(frame.width(), frame.height(), px.to_vec(), max_dim)
}

fn decode_heif(data: &[u8], max_dim: u32) -> Option<Decoded> {
    let image = heifer::decode(data).ok()?;
    let (w, h) = (image.width, image.height);
    let rgba = image.to_rgba8();
    fit_rgba(w, h, rgba, max_dim)
}

fn decode_jxl(data: &[u8], max_dim: u32) -> Option<Decoded> {
    let decoder = jxl_oxide::integration::JxlDecoder::new(Cursor::new(data)).ok()?;
    let img = DynamicImage::from_decoder(decoder).ok()?;
    from_dynamic(img, max_dim)
}

fn decode_psd(data: &[u8], max_dim: u32) -> Option<Decoded> {
    use zune_core::bytestream::ZCursor;
    use zune_core::colorspace::ColorSpace;
    use zune_psd::PSDDecoder;

    let mut decoder = PSDDecoder::new(ZCursor::new(data));
    decoder.decode_headers().ok()?;
    let (w, h) = decoder.dimensions()?;
    let colors = decoder.colorspace()?;
    let raw = decoder.decode_raw().ok()?;
    let channels = match colors {
        ColorSpace::RGB => 3usize,
        ColorSpace::RGBA => 4usize,
        ColorSpace::Luma => 1usize,
        ColorSpace::LumaA => 2usize,
        _ => return None,
    };
    let pixel_count = w.checked_mul(h)?;
    if raw.len() < pixel_count * channels {
        return None;
    }
    let mut rgba = Vec::with_capacity(pixel_count * 4);
    for chunk in raw.chunks_exact(channels).take(pixel_count) {
        match channels {
            1 => {
                let l = chunk[0];
                rgba.extend_from_slice(&[l, l, l, 255]);
            }
            2 => {
                let l = chunk[0];
                rgba.extend_from_slice(&[l, l, l, chunk[1]]);
            }
            3 => rgba.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]),
            _ => rgba.extend_from_slice(&[chunk[0], chunk[1], chunk[2], chunk[3]]),
        }
    }
    fit_rgba(w as u32, h as u32, rgba, max_dim)
}

fn decode_wbmp(data: &[u8], max_dim: u32) -> Option<Decoded> {
    let mut decoder = wbmp::Decoder::new(data).ok()?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || w > 8192 || h > 8192 {
        return None;
    }
    let mut gray = vec![0u8; (w as usize) * (h as usize)];
    decoder.read_image_data(&mut gray).ok()?;
    let mut rgba = Vec::with_capacity(gray.len() * 4);
    for g in gray {
        rgba.extend_from_slice(&[g, g, g, 255]);
    }
    fit_rgba(w, h, rgba, max_dim)
}

/// Decode any supported image. Returns `None` when the format is not known.
pub fn decode_image(data: &[u8], name: &str, max_dim: u32) -> Option<Decoded> {
    if data.is_empty() {
        return None;
    }
    let ext = ext_of(name);

    // RAW camera files (flashraw handles 40+ RAW variants).
    if flashraw::supports(data).is_some() {
        if let Some(d) = decode_raw(data, max_dim) {
            return Some(d);
        }
    }

    if is_heif(data) {
        if let Some(d) = decode_heif(data, max_dim) {
            return Some(d);
        }
    }

    if is_jxl(data) {
        if let Some(d) = decode_jxl(data, max_dim) {
            return Some(d);
        }
    }

    if is_psd(data) {
        if let Some(d) = decode_psd(data, max_dim) {
            return Some(d);
        }
    }

    if ext == "wbmp" {
        if let Some(d) = decode_wbmp(data, max_dim) {
            return Some(d);
        }
    }

    if ext == "tga" {
        if let Some(d) = decode_with_image(data, Some(ImageFormat::Tga), max_dim) {
            return Some(d);
        }
    }

    // TIFF family and other formats supported by the image crate.
    decode_with_image(data, None, max_dim)
}
