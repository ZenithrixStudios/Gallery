//! MPEG-1 video support.
//!
//! Android and the WebView cannot play MPEG-1 program streams (.mpg/.mpeg).
//! This module demuxes the file, decodes MPEG-1 video and MP2 audio in pure
//! Rust, re-encodes to H.264 + AAC and writes a normal MP4 file.

use crate::decode::Decoded;
use fdk_aac_rs::encoder::{Aot, Bitrate, ChannelMode, Encoder as AacEncoder, Transport};
use filmcraft_mpegts::{Codec, Kind};
use mp4::{
    AacConfig, AudioObjectType, AvcConfig, ChannelConfig, MediaConfig, Mp4Config, Mp4Sample,
    Mp4Writer, SampleFreqIndex, TrackConfig, TrackType,
};
use plmpeg::{DecodeStatus, Decoder as MpegDecoder};
use rusty_h264_common::YuvFrame;
use rusty_h264_encoder::{Encoder as H264Encoder, EncoderConfig};
use std::fs::File;

fn is_mpeg_ps(data: &[u8]) -> bool {
    // MPEG-PS pack header start code, or sequence header start code.
    (data.len() >= 4 && data[0] == 0 && data[1] == 0 && data[2] == 1 && (data[3] == 0xBA || data[3] == 0xB3))
        || (data.len() >= 8 && data[4] == 0 && data[5] == 0 && data[6] == 1 && data[7] == 0xBA)
}

/// Converts one decoded plmpeg frame (padded 4:2:0) to a tight RGBA image.
fn frame_to_rgba(f: &plmpeg::Frame) -> Option<Decoded> {
    let w = f.width & !1;
    let h = f.height & !1;
    if w == 0 || h == 0 {
        return None;
    }
    let mut rgba = vec![255u8; w * h * 4];
    for row in 0..h {
        let yrow = row * f.y.width;
        let crow = (row / 2) * f.cb.width;
        for col in 0..w {
            let y = f.y.data[yrow + col] as f32;
            let u = f.cb.data[crow + col / 2] as f32 - 128.0;
            let v = f.cr.data[crow + col / 2] as f32 - 128.0;
            let r = (y + 1.402 * v).clamp(0.0, 255.0) as u8;
            let g = (y - 0.344136 * u - 0.714136 * v).clamp(0.0, 255.0) as u8;
            let b = (y + 1.772 * u).clamp(0.0, 255.0) as u8;
            let o = (row * w + col) * 4;
            rgba[o] = r;
            rgba[o + 1] = g;
            rgba[o + 2] = b;
        }
    }
    Some(Decoded { width: w as u32, height: h as u32, rgba })
}

fn frame_to_yuv(f: &plmpeg::Frame) -> Option<YuvFrame> {
    let w = f.width & !1;
    let h = f.height & !1;
    if w == 0 || h == 0 {
        return None;
    }
    let cw = w / 2;
    let ch = h / 2;
    if f.y.width < w || f.y.height < h || f.cb.width < cw || f.cb.height < ch || f.cr.width < cw || f.cr.height < ch {
        return None;
    }
    let mut y = vec![0u8; w * h];
    for row in 0..h {
        let src = row * f.y.width;
        y[row * w..(row + 1) * w].copy_from_slice(&f.y.data[src..src + w]);
    }
    let mut u = vec![0u8; cw * ch];
    let mut v = vec![0u8; cw * ch];
    for row in 0..ch {
        let src_u = row * f.cb.width;
        u[row * cw..(row + 1) * cw].copy_from_slice(&f.cb.data[src_u..src_u + cw]);
        let src_v = row * f.cr.width;
        v[row * cw..(row + 1) * cw].copy_from_slice(&f.cr.data[src_v..src_v + cw]);
    }
    Some(YuvFrame { width: w, height: h, y, u, v })
}

/// Decodes the first video frame of an MPEG-PS file. Used for grid thumbnails.
pub fn mpeg1_first_frame(data: &[u8], max_dim: u32) -> Option<Decoded> {
    if !is_mpeg_ps(data) {
        return None;
    }
    let file = filmcraft_mpegts::open(data).ok()?;
    let vs = file.find(Kind::Video, |c| matches!(c, Codec::Mpeg1Video | Codec::Mpeg2Video))?;
    let mut dec = MpegDecoder::new();
    let count = file.streams[vs].units.len().min(120);
    for i in 0..count {
        let unit = file.read_unit(data, vs, i).ok()?;
        if dec.push(&unit).is_err() {
            break;
        }
        loop {
            match dec.decode() {
                Ok(DecodeStatus::FrameReady) => {
                    let img = frame_to_rgba(dec.frame()?)?;
                    return crate::decode::fit_rgba(img.width, img.height, img.rgba, max_dim);
                }
                Ok(DecodeStatus::NeedMoreData) | Ok(DecodeStatus::EndOfStream) => break,
                Err(_) => return None,
            }
        }
    }
    None
}

fn annexb_nals(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut i = 0usize;
    let mut start: Option<usize> = None;
    while i + 3 <= data.len() {
        let is_sc = data[i] == 0
            && data[i + 1] == 0
            && (data[i + 2] == 1 || (i + 4 <= data.len() && data[i + 2] == 0 && data[i + 3] == 1));
        if is_sc {
            if let Some(s) = start {
                if i > s {
                    out.push(&data[s..i]);
                }
            }
            i += if data[i + 2] == 1 { 3 } else { 4 };
            start = Some(i);
        } else {
            i += 1;
        }
    }
    if let Some(s) = start {
        if s < data.len() {
            out.push(&data[s..]);
        }
    }
    out
}

struct VideoSample {
    start: u64,
    duration: u32,
    sync: bool,
    data: Vec<u8>,
}

struct AudioSample {
    start: u64,
    duration: u32,
    data: Vec<u8>,
}

fn sample_freq_index(sr: u32) -> SampleFreqIndex {
    match sr {
        96000 => SampleFreqIndex::Freq96000,
        88200 => SampleFreqIndex::Freq88200,
        64000 => SampleFreqIndex::Freq64000,
        48000 => SampleFreqIndex::Freq48000,
        44100 => SampleFreqIndex::Freq44100,
        32000 => SampleFreqIndex::Freq32000,
        24000 => SampleFreqIndex::Freq24000,
        22050 => SampleFreqIndex::Freq22050,
        16000 => SampleFreqIndex::Freq16000,
        12000 => SampleFreqIndex::Freq12000,
        11025 => SampleFreqIndex::Freq11025,
        8000 => SampleFreqIndex::Freq8000,
        _ => SampleFreqIndex::Freq44100,
    }
}

/// Transcodes an MPEG-1 program stream to an H.264 + AAC MP4 file.
pub fn transcode_mpeg1(data: &[u8], out_path: &str) -> Result<(), String> {
    if !is_mpeg_ps(data) {
        return Err("not an MPEG-1 program stream".into());
    }
    let file = filmcraft_mpegts::open(data).map_err(|e| format!("demux: {e}"))?;
    let vs = file
        .find(Kind::Video, |c| matches!(c, Codec::Mpeg1Video | Codec::Mpeg2Video))
        .ok_or("no MPEG-1 video stream")?;
    let audio_idx = file.find(Kind::Audio, |c| matches!(c, Codec::MpegAudio));

    // ---- Video decode ----
    let mut dec = MpegDecoder::new();
    let vunits = file.streams[vs].units.len();
    for i in 0..vunits {
        let unit = file.read_unit(data, vs, i).map_err(|e| format!("read video unit: {e}"))?;
        let _ = dec.push(&unit);
    }
    dec.finish();
    let mut frames: Vec<YuvFrame> = Vec::new();
    loop {
        match dec.decode() {
            Ok(DecodeStatus::FrameReady) => {
                if let Some(f) = dec.frame() {
                    if let Some(yuv) = frame_to_yuv(f) {
                        frames.push(yuv);
                    }
                }
            }
            Ok(DecodeStatus::NeedMoreData) | Ok(DecodeStatus::EndOfStream) => break,
            Err(e) => {
                if frames.is_empty() {
                    return Err(format!("video decode: {e}"));
                }
                break;
            }
        }
    }
    if frames.is_empty() {
        return Err("no video frames".into());
    }
    let (w, h) = (frames[0].width, frames[0].height);
    if w > 4096 || h > 4096 {
        return Err("video is too large".into());
    }
    let fps = dec.sequence().map(|s| s.frame_rate.as_f64()).filter(|v| *v > 1.0).unwrap_or(25.0);

    // ---- Video encode (H.264 Annex-B) ----
    let mut cfg = EncoderConfig::new(w, h);
    cfg.qp = 26;
    cfg.gop_size = 60;
    cfg.scenecut = 0;
    cfg.lookahead = 0;
    cfg.bitrate = 0;
    cfg.framerate = fps as f32;
    let mut enc = H264Encoder::new(cfg).map_err(|e| format!("h264 init: {e}"))?;
    let mut v_samples: Vec<VideoSample> = Vec::new();
    let mut sps: Vec<u8> = Vec::new();
    let mut pps: Vec<u8> = Vec::new();
    let mut dur = (90000.0 / fps).round() as u32;
    if dur == 0 {
        dur = 3000;
    }
    let mut ts = 0u64;

    fn add_au(
        au: Vec<u8>,
        ts: &mut u64,
        dur: u32,
        v_samples: &mut Vec<VideoSample>,
        sps: &mut Vec<u8>,
        pps: &mut Vec<u8>,
    ) {
        if !au.is_empty() {
            let mut sample = Vec::new();
            let mut sync = false;
            for nal in annexb_nals(&au) {
                if nal.is_empty() {
                    continue;
                }
                match nal[0] & 0x1f {
                    7 => {
                        if sps.is_empty() {
                            *sps = nal.to_vec();
                        }
                        continue;
                    }
                    8 => {
                        if pps.is_empty() {
                            *pps = nal.to_vec();
                        }
                        continue;
                    }
                    6 | 9 | 12 => continue,
                    5 => sync = true,
                    _ => {}
                }
                sample.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                sample.extend_from_slice(nal);
            }
            if !sample.is_empty() {
                v_samples.push(VideoSample { start: *ts, duration: dur, sync, data: sample });
            }
        }
        *ts += dur as u64;
    }

    for f in &frames {
        let au = enc.encode(f);
        add_au(au, &mut ts, dur, &mut v_samples, &mut sps, &mut pps);
    }
    let tail = enc.flush();
    add_au(tail, &mut ts, dur, &mut v_samples, &mut sps, &mut pps);
    drop(frames);
    if v_samples.is_empty() || sps.is_empty() || pps.is_empty() {
        return Err("h264 encode failed".into());
    }

    // ---- Audio decode (MP2) + encode (AAC) ----
    let mut a_samples: Vec<AudioSample> = Vec::new();
    let mut sr = 44100u32;
    let mut channels = 2usize;
    if let Some(aidx) = audio_idx {
        let aunits = file.streams[aidx].units.len();
        let mut pcm: Vec<Vec<i16>> = Vec::new();
        for i in 0..aunits {
            let unit = match file.read_unit(data, aidx, i) {
                Ok(u) => u,
                Err(_) => continue,
            };
            if let Ok(df) = oxideav_mp2::frame::decode_frame(&unit) {
                let hdr_sr = df.header.sample_rate;
                let hdr_ch = df.header.channels().min(2).max(1);
                sr = hdr_sr;
                channels = hdr_ch;
                while pcm.len() < hdr_ch {
                    pcm.push(Vec::new());
                }
                for (c, samples) in df.pcm.iter().take(hdr_ch).enumerate() {
                    for s in samples {
                        pcm[c].push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
                    }
                }
            }
        }
        if !pcm.is_empty() && pcm[0].len() >= 1024 {
            let nper = pcm.iter().map(|c| c.len()).min().unwrap_or(0);
            let mut inter: Vec<i16> = Vec::with_capacity(nper * channels);
            for i in 0..nper {
                for c in 0..channels {
                    inter.push(pcm[c].get(i).copied().unwrap_or(0));
                }
            }
            let chmode = if channels == 1 { ChannelMode::Mono } else { ChannelMode::Stereo };
            let bitrate = if channels == 1 { 96000 } else { 128000 };
            if let Ok(mut aenc) = AacEncoder::builder()
                .aot(Aot::AacLc)
                .sample_rate(sr)
                .channel_mode(chmode)
                .bitrate(Bitrate::Cbr(bitrate))
                .transport(Transport::Raw)
                .build()
            {
                if let Ok(info) = aenc.info() {
                    let flen = info.frame_length() as usize;
                    if flen > 0 {
                        let mut out = vec![0u8; info.max_out_buf_bytes() as usize];
                        let mut input: &[i16] = &inter;
                        let mut ts_a = 0u64;
                        let adur = flen as u32;
                        while !input.is_empty() {
                            match aenc.encode(input, &mut out) {
                                Ok(r) => {
                                    let n_in = r.in_samples();
                                    let n_out = r.out_bytes();
                                    if n_out > 0 {
                                        a_samples.push(AudioSample { start: ts_a, duration: adur, data: out[..n_out].to_vec() });
                                        ts_a += adur as u64;
                                    }
                                    if n_in == 0 {
                                        break;
                                    }
                                    input = &input[n_in.min(input.len())..];
                                }
                                Err(_) => break,
                            }
                        }
                        loop {
                            match aenc.flush(&mut out) {
                                Ok(r) => {
                                    let n_out = r.out_bytes();
                                    if n_out > 0 {
                                        a_samples.push(AudioSample { start: ts_a, duration: adur, data: out[..n_out].to_vec() });
                                        ts_a += adur as u64;
                                    } else {
                                        break;
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                    }
                }
            }
        }
    }
    if a_samples.len() < 2 {
        a_samples.clear();
    }

    // ---- MP4 mux ----
    let f = File::create(out_path).map_err(|e| format!("create output: {e}"))?;
    let mcfg = Mp4Config {
        major_brand: "isom".parse().map_err(|e| format!("brand: {e}"))?,
        minor_version: 512,
        compatible_brands: vec![
            "isom".parse().map_err(|e| format!("brand: {e}"))?,
            "iso2".parse().map_err(|e| format!("brand: {e}"))?,
            "avc1".parse().map_err(|e| format!("brand: {e}"))?,
            "mp41".parse().map_err(|e| format!("brand: {e}"))?,
        ],
        timescale: 1000,
    };
    let mut mux = Mp4Writer::write_start(f, &mcfg).map_err(|e| format!("mp4 start: {e}"))?;
    let vconf = TrackConfig {
        track_type: TrackType::Video,
        timescale: 90000,
        language: "und".to_string(),
        media_conf: MediaConfig::AvcConfig(AvcConfig {
            width: w as u16,
            height: h as u16,
            seq_param_set: sps,
            pic_param_set: pps,
        }),
    };
    mux.add_track(&vconf).map_err(|e| format!("mp4 video track: {e}"))?;
    let vid = 1u32;
    let has_audio = !a_samples.is_empty();
    let aud = 2u32;
    let mut audio_bitrate = 0u32;
    if has_audio {
        audio_bitrate = if channels == 1 { 96000 } else { 128000 };
        let chan = if channels == 1 { ChannelConfig::Mono } else { ChannelConfig::Stereo };
        let aconf = TrackConfig {
            track_type: TrackType::Audio,
            timescale: sr,
            language: "und".to_string(),
            media_conf: MediaConfig::AacConfig(AacConfig {
                bitrate: audio_bitrate,
                profile: AudioObjectType::AacLowComplexity,
                freq_index: sample_freq_index(sr),
                chan_conf: chan,
            }),
        };
        mux.add_track(&aconf).map_err(|e| format!("mp4 audio track: {e}"))?;
    }
    // Interleave samples by time so the player starts fast.
    let mut order: Vec<(f64, u8, usize)> = Vec::with_capacity(v_samples.len() + a_samples.len());
    for (i, s) in v_samples.iter().enumerate() {
        order.push((s.start as f64 / 90.0, 0, i));
    }
    if has_audio {
        for (i, s) in a_samples.iter().enumerate() {
            order.push((s.start as f64 * 1000.0 / sr as f64, 1, i));
        }
    }
    order.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    for (_, track, i) in order {
        if track == 0 {
            let s = &v_samples[i];
            let sample = Mp4Sample {
                start_time: s.start,
                duration: s.duration,
                rendering_offset: 0,
                is_sync: s.sync,
                bytes: s.data.clone().into(),
            };
            mux.write_sample(vid, &sample).map_err(|e| format!("mp4 video sample: {e}"))?;
        } else {
            let s = &a_samples[i];
            let sample = Mp4Sample {
                start_time: s.start,
                duration: s.duration,
                rendering_offset: 0,
                is_sync: true,
                bytes: s.data.clone().into(),
            };
            mux.write_sample(aud, &sample).map_err(|e| format!("mp4 audio sample: {e}"))?;
        }
    }
    mux.write_end().map_err(|e| format!("mp4 end: {e}"))?;
    let _ = audio_bitrate;
    Ok(())
}
