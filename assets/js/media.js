/* Gallery — media helpers: type detection, formatting and preview thumbnails. */
(function (global) {
  'use strict';

  var IMAGE_EXT = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png',
    apng: 'image/apng', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml',
    ico: 'image/x-icon',
    tif: 'image/tiff', tiff: 'image/tiff', tga: 'image/x-tga', qoi: 'image/qoi',
    exr: 'image/x-exr', hdr: 'image/vnd.radiance',
    pnm: 'image/x-portable-anymap', pbm: 'image/x-portable-bitmap', pgm: 'image/x-portable-graymap',
    ppm: 'image/x-portable-pixmap', pam: 'image/x-portable-arbitrarymap', pfm: 'image/x-portable-floatmap',
    ff: 'image/x-farbfeld', farbfeld: 'image/x-farbfeld', wbmp: 'image/vnd.wap.wbmp',
    jxl: 'image/jxl', psd: 'image/vnd.adobe.photoshop', psb: 'image/vnd.adobe.photoshop',
    cr2: 'image/x-canon-cr2', cr3: 'image/x-canon-cr3', dng: 'image/x-adobe-dng', nef: 'image/x-nikon-nef',
    arw: 'image/x-sony-arw', raf: 'image/x-fuji-raf', rw2: 'image/x-panasonic-rw2',
    orf: 'image/x-olympus-orf', pef: 'image/x-pentax-pef', srw: 'image/x-samsung-srw',
    x3f: 'image/x-sigma-x3f', iiq: 'image/x-phaseone-iiq', '3fr': 'image/x-hasselblad-3fr',
    fff: 'image/x-hasselblad-fff', gpr: 'image/x-gopro-gpr', nrw: 'image/x-nikon-nrw',
    kdc: 'image/x-kodak-kdc', dcr: 'image/x-kodak-dcr', mrw: 'image/x-minolta-mrw',
    rwl: 'image/x-leica-rwl', raw: 'image/x-panasonic-raw', erf: 'image/x-epson-erf',
    sr2: 'image/x-sony-sr2', mdc: 'image/x-minolta-mdc'
  };
  var VIDEO_EXT = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    mkv: 'video/x-matroska', '3gp': 'video/3gpp', '3g2': 'video/3gpp2', avi: 'video/x-msvideo',
    ogv: 'video/ogg', flv: 'video/x-flv', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg',
    mpeg: 'video/mpeg', m2ts: 'video/mp2t', ts: 'video/mp2t'
  };
  /* Formats the Android WebView can display without help. */
  var WEB_IMAGE_EXT = {
    jpg: 1, jpeg: 1, jfif: 1, png: 1, apng: 1, gif: 1, webp: 1, bmp: 1,
    avif: 1, svg: 1, ico: 1
  };

  function extOf(name) {
    var match = /\.([a-z0-9]+)$/i.exec(String(name || ''));
    return match ? match[1].toLowerCase() : '';
  }

  /** Returns 'image', 'video' or null. MIME type wins; extension is the fallback. */
  function kindFromName(name, mime) {
    mime = String(mime || '').toLowerCase();
    if (mime.indexOf('image/') === 0) return 'image';
    if (mime.indexOf('video/') === 0) return 'video';
    var ext = extOf(name);
    if (IMAGE_EXT[ext]) return 'image';
    if (VIDEO_EXT[ext]) return 'video';
    return null;
  }

  function mimeFromName(name, mime) {
    if (mime) return mime;
    var ext = extOf(name);
    return IMAGE_EXT[ext] || VIDEO_EXT[ext] || 'application/octet-stream';
  }

  /** Stable 53-bit string hash (cyrb53), used for local IDs and duplicate checks. */
  function hash(str, seed) {
    str = String(str);
    var h1 = 0xdeadbeef ^ (seed || 0);
    var h2 = 0x41c6ce57 ^ (seed || 0);
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function formatDuration(seconds) {
    if (seconds == null || !isFinite(seconds) || seconds < 0) return '';
    var total = Math.round(seconds);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var mm = String(m).padStart(2, '0');
    var ss = String(s).padStart(2, '0');
    if (h > 0) return h + ':' + mm + ':' + ss;
    return mm + ':' + ss;
  }

  function formatBytes(bytes, decimals) {
    bytes = Number(bytes) || 0;
    if (bytes < 1024) return bytes + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var value = bytes / 1024;
    var idx = 0;
    while (value >= 1024 && idx < units.length - 1) { value /= 1024; idx++; }
    var places = decimals == null ? (value >= 100 ? 0 : 1) : decimals;
    return value.toFixed(places).replace(/\.0$/, '') + ' ' + units[idx];
  }

  /** Compact cache size like the settings screen ("0MB", "60MB", "1.4MB"). */
  function formatCacheSize(bytes) {
    bytes = Number(bytes) || 0;
    if (bytes <= 0) return '0MB';
    if (bytes < 1024 * 1024) {
      var kb = bytes / 1024;
      return (kb < 10 ? kb.toFixed(1).replace(/\.0$/, '') : String(Math.round(kb))) + 'KB';
    }
    var mb = bytes / (1024 * 1024);
    if (mb >= 1000) return (mb / 1024).toFixed(1).replace(/\.0$/, '') + 'GB';
    return (mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : String(Math.round(mb))) + 'MB';
  }

  function loadBitmap(blob) {
    return new Promise(function (resolve, reject) {
      if (typeof global.createImageBitmap === 'function') {
        global.createImageBitmap(blob, { imageOrientation: 'from-image' })
          .then(resolve)
          .catch(function () {
            global.createImageBitmap(blob).then(resolve).catch(function () { reject(new Error('decode')); });
          });
        return;
      }
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try {
        canvas.toBlob(function (blob) { resolve(blob || null); }, type, quality);
      } catch (err) {
        resolve(null);
      }
    });
  }

  /**
   * Builds a small, square, center-cropped preview for the grid / album cover.
   * Returns a Blob or null when the device cannot decode the image.
   */
  async function createSquareThumb(blob, max) {
    max = max || 480;
    var source = null;
    try {
      source = await loadBitmap(blob);
      var sw = source.width || source.naturalWidth;
      var sh = source.height || source.naturalHeight;
      if (!sw || !sh) return null;
      var side = Math.min(sw, sh);
      var sx = Math.floor((sw - side) / 2);
      var sy = Math.floor((sh - side) / 2);
      var canvas = document.createElement('canvas');
      canvas.width = max;
      canvas.height = max;
      var ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#1b1b1e';
      ctx.fillRect(0, 0, max, max);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, sx, sy, side, side, 0, 0, max, max);
      var out = await canvasToBlob(canvas, 'image/webp', 0.82);
      if (!out || !out.size) out = await canvasToBlob(canvas, 'image/jpeg', 0.82);
      return out && out.size ? out : null;
    } catch (err) {
      return null;
    } finally {
      if (source && typeof source.close === 'function') {
        try { source.close(); } catch (e) { /* ignore */ }
      }
    }
  }

  function isImageSupported(mime) {
    mime = String(mime || '').toLowerCase();
    return !(mime.indexOf('heic') !== -1 || mime.indexOf('heif') !== -1);
  }

  /** True when an imported image needs the native Android decoder to show. */
  function needsNative(name, mime) {
    var ext = extOf(name);
    if (ext && WEB_IMAGE_EXT[ext]) return false;
    if (ext && IMAGE_EXT[ext]) return true;
    var m = String(mime || '').toLowerCase();
    if (m.indexOf('image/') !== 0) return false;
    if (m === 'image/jpeg' || m === 'image/png' || m === 'image/gif' || m === 'image/webp'
      || m === 'image/bmp' || m === 'image/svg+xml' || m === 'image/x-icon' || m === 'image/apng') return false;
    return true;
  }

  /** True when an imported MPEG-1 video needs the native transcoder. */
  function needsNativeVideo(name, mime) {
    var ext = extOf(name);
    if (ext === 'mpg' || ext === 'mpeg') return true;
    var m = String(mime || '').toLowerCase();
    return m === 'video/mpeg' || m === 'video/mpg' || m === 'video/x-mpeg';
  }

  /* ----------------------------- EXIF ------------------------------- */

  function parseTiff(view, start, total) {
    if (start + 8 > total) return null;
    var bo = view.getUint16(start, false);
    var le;
    if (bo === 0x4949) le = true;
    else if (bo === 0x4D4D) le = false;
    else return null;
    if (view.getUint16(start + 2, le) !== 42) return null;
    var out = { date: 0, lat: null, lon: null, orientation: 0 };
    function typeSize(t) {
      return ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 })[t] || 0;
    }
    function readValues(entryOff) {
      var type = view.getUint16(entryOff + 2, le);
      var count = view.getUint32(entryOff + 4, le);
      var unit = typeSize(type);
      if (!unit || count > 4096) return null;
      var size = unit * count;
      var off = entryOff + 8;
      if (size > 4) off = start + view.getUint32(entryOff + 8, le);
      if (off < 0 || off + size > total) return null;
      var vals = [];
      for (var i = 0; i < count; i++) {
        var o = off + i * unit;
        if (type === 2) vals.push(String.fromCharCode(view.getUint8(o)));
        else if (type === 3) vals.push(view.getUint16(o, le));
        else if (type === 4) vals.push(view.getUint32(o, le));
        else if (type === 5) vals.push(view.getUint32(o, le) / (view.getUint32(o + 4, le) || 1));
        else if (type === 10) vals.push(view.getInt32(o, le) / (view.getInt32(o + 4, le) || 1));
        else if (type === 1 || type === 7) vals.push(view.getUint8(o));
        else if (type === 9) vals.push(view.getInt32(o, le));
        else vals.push(0);
      }
      return vals;
    }
    function readIfd(ifdOff, handler) {
      if (ifdOff < 0 || ifdOff + 2 > total) return;
      var n = view.getUint16(ifdOff, le);
      for (var i = 0; i < n; i++) {
        var e = ifdOff + 2 + i * 12;
        if (e + 12 > total) break;
        handler(view.getUint16(e, le), e);
      }
    }
    var exifOff = -1, gpsOff = -1, dateStr = '';
    readIfd(start + view.getUint32(start + 4, le), function (tag, e) {
      if (tag === 0x0112) { var v = readValues(e); if (v && v.length) out.orientation = v[0] || 0; }
      else if (tag === 0x0132) { var d = readValues(e); if (d) dateStr = d.join(''); }
      else if (tag === 0x8769) { var x = readValues(e); if (x && x.length) exifOff = start + x[0]; }
      else if (tag === 0x8825) { var g = readValues(e); if (g && g.length) gpsOff = start + g[0]; }
    });
    if (exifOff >= 0) {
      readIfd(exifOff, function (tag, e) {
        if (tag === 0x9003) {
          var d = readValues(e);
          if (d) {
            var s = d.join('').replace(/\0[\s\S]*$/, '').trim();
            if (s) dateStr = s;
          }
        }
      });
    }
    if (gpsOff >= 0) {
      var latRef = 'N', lonRef = 'E', latV = null, lonV = null;
      readIfd(gpsOff, function (tag, e) {
        var v = readValues(e);
        if (!v) return;
        if (tag === 1) latRef = (v.join('') || 'N').charAt(0).toUpperCase();
        else if (tag === 2) latV = v;
        else if (tag === 3) lonRef = (v.join('') || 'E').charAt(0).toUpperCase();
        else if (tag === 4) lonV = v;
      });
      if (latV && latV.length >= 3 && lonV && lonV.length >= 3) {
        var lat = latV[0] + latV[1] / 60 + latV[2] / 3600;
        var lon = lonV[0] + lonV[1] / 60 + lonV[2] / 3600;
        if (latRef === 'S') lat = -lat;
        if (lonRef === 'W') lon = -lon;
        if (isFinite(lat) && isFinite(lon) && (lat !== 0 || lon !== 0)) { out.lat = lat; out.lon = lon; }
      }
    }
    if (dateStr) {
      var m = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(dateStr);
      if (m) {
        var ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime();
        if (isFinite(ts) && ts > 0) out.date = ts;
      }
    }
    if (!out.date && !out.lat && !out.orientation) return null;
    return out;
  }

  /** Reads EXIF date, GPS and orientation from a JPEG, WebP or PNG buffer. */
  function parseExifBuffer(buf) {
    if (!buf || buf.byteLength < 16) return null;
    try {
      var view = new DataView(buf);
      var bytes = new Uint8Array(buf);
      function ascii(a, b) {
        var s = '';
        for (var i = a; i < b && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return s;
      }
      var tiff = -1;
      if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
        var p = 2;
        while (p + 4 <= bytes.length) {
          if (bytes[p] !== 0xFF) break;
          var marker = bytes[p + 1];
          if (marker === 0xFF) { p += 1; continue; }
          if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { p += 2; continue; }
          if (marker === 0xDA) break;
          var len = view.getUint16(p + 2);
          if (marker === 0xE1 && len > 8 && ascii(p + 4, p + 10) === 'Exif\x00\x00') { tiff = p + 10; break; }
          p += 2 + len;
        }
      } else if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
        var q = 12;
        while (q + 8 <= bytes.length) {
          var id = ascii(q, q + 4);
          var size = view.getUint32(q + 4, true);
          if (id === 'EXIF') {
            tiff = q + 8;
            if (ascii(tiff, tiff + 6) === 'Exif\x00\x00') tiff += 6;
            break;
          }
          q += 8 + size + (size & 1);
        }
      } else if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') {
        var r = 8;
        while (r + 8 <= bytes.length) {
          var id2 = ascii(r + 4, r + 8);
          var size2 = view.getUint32(r, false);
          if (id2 === 'eXIf') { tiff = r + 8; break; }
          if (id2 === 'IEND') break;
          r += 12 + size2;
        }
      }
      return tiff > 0 ? parseTiff(view, tiff, bytes.length) : null;
    } catch (err) {
      return null;
    }
  }

  /** Reads EXIF from a File/Blob without loading large files fully. */
  async function readExif(blob) {
    if (!blob || !blob.size) return null;
    try {
      var headSize = Math.min(blob.size, 262144);
      var res = parseExifBuffer(await blob.slice(0, headSize).arrayBuffer());
      if (res || blob.size <= headSize) return res;
      if (blob.size <= 8 * 1024 * 1024) return parseExifBuffer(await blob.arrayBuffer());
      return null;
    } catch (err) {
      return null;
    }
  }

  global.GalleryMedia = {
    extOf: extOf,
    kindFromName: kindFromName,
    mimeFromName: mimeFromName,
    hash: hash,
    formatDuration: formatDuration,
    formatBytes: formatBytes,
    formatCacheSize: formatCacheSize,
    createSquareThumb: createSquareThumb,
    isImageSupported: isImageSupported,
    needsNative: needsNative,
    needsNativeVideo: needsNativeVideo,
    parseExifBuffer: parseExifBuffer,
    readExif: readExif
  };
})(window);
