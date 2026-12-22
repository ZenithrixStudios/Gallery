/* Gallery — media helpers: type detection, formatting and preview thumbnails. */
(function (global) {
  'use strict';

  var IMAGE_EXT = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png',
    apng: 'image/apng', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml',
    ico: 'image/x-icon'
  };
  var VIDEO_EXT = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    mkv: 'video/x-matroska', '3gp': 'video/3gpp', '3g2': 'video/3gpp2', avi: 'video/x-msvideo',
    ogv: 'video/ogg', flv: 'video/x-flv', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg',
    mpeg: 'video/mpeg', m2ts: 'video/mp2t'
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
   * Returns a Blob or null when the browser cannot decode the image.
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

  function isImageSupportedByBrowser(mime) {
    mime = String(mime || '').toLowerCase();
    return !(mime.indexOf('heic') !== -1 || mime.indexOf('heif') !== -1);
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
    isImageSupportedByBrowser: isImageSupportedByBrowser
  };
})(window);
