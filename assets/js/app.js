/* Gallery — application logic (part 1: state, rendering, grids, albums, settings view) */
(function () {
  'use strict';

  var Icons = window.Icons;
  var Store = window.GalleryStore;
  var Media = window.GalleryMedia;
  var mi = Icons.mi;
  var esc = Icons.escapeAttr;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  function nextFrame() { return new Promise(function (r) { requestAnimationFrame(function () { r(); }); }); }

  var THEME_COLORS = Store.THEME_COLORS;
  var TABS = [
    { id: 'photos', label: 'Photos', icon: 'image' },
    { id: 'videos', label: 'Videos', icon: 'smart_display' },
    { id: 'albums', label: 'Albums', icon: 'photo_library' },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ];
  var SORT_OPTIONS = [
    { value: 'newest', label: 'Newest first' },
    { value: 'oldest', label: 'Oldest first' },
    { value: 'name_asc', label: 'Name (A–Z)' },
    { value: 'name_desc', label: 'Name (Z–A)' },
    { value: 'largest', label: 'Largest first' }
  ];
  var APP_VERSION = '1.3.0';
  var LOOP_LABELS = { all: 'Loop All', one: 'Single Loop', off: 'No Loop' };
  var TRANSITION_LABELS = { natural: 'Natural', fade: 'Fade', slide: 'Slide', zoom: 'Zoom', none: 'None' };
  var SCREEN_LABELS = { albums: 'Albums', photos: 'Photos', videos: 'Videos', settings: 'Settings' };
  var THEME_LABELS = { dark: 'Dark', light: 'Light', system: 'System default', auto: 'Auto' };

  var State = {
    settings: Store.defaults(),
    items: [],
    device: [],
    devById: new Map(),
    deviceFavs: new Set(),
    media: { access: 'none', loaded: false, loading: false, lastLoad: 0, count: 0, error: '' },
    byId: new Map(),
    roots: [],
    route: { name: 'tabs', tab: 'albums' },
    lastTabsTab: 'albums',
    albumLayout: 'grid',
    search: { active: false, query: '' },
    selection: null,
    viewer: null,
    sheet: null,
    cache: { count: 0, size: 0 },
    cancelImport: false,
    hiddenRevealed: false,
    ready: false
  };

  var mainEl, headerEl, tabbarEl, viewerEl, stageEl, wrapEl, sheetRoot, progressRoot, selectionBarEl;
  var tileObserver = null;
  var urlCache = new Map();
  var tabViewCache = new Map();
  var currentPane = null;
  var thumbCache = new Map();
  var THUMB_CACHE_LIMIT = 400;
  var loadQueue = [];
  var loadActive = 0;
  var LOAD_LIMIT = 4;
  var viewerToken = 0;
  var viewerShowFilename = false;
  var saveTimer = null;
  var lastTabActive = null;
  var lastViewKey = '';
  var lastViewKind = '';
  var tabPopTimer = null;

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ */
  /* Theme                                                               */
  /* ------------------------------------------------------------------ */
  function hexToRgb(hex) {
    var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [2, 119, 189];
  }

  function currentThemeColor() {
    var want = String(State.settings.themeColor || '').toLowerCase();
    for (var i = 0; i < THEME_COLORS.length; i++) {
      if (THEME_COLORS[i].bright.toLowerCase() === want) return THEME_COLORS[i];
    }
    return THEME_COLORS[0];
  }

  function applyTheme() {
    var mode = State.settings.themeMode;
    var dark;
    if (mode === 'dark') dark = true;
    else if (mode === 'light') dark = false;
    else dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var c = currentThemeColor();
    var rgb = hexToRgb(c.accent);
    var rootStyle = document.documentElement.style;
    rootStyle.setProperty('--accent', c.accent);
    rootStyle.setProperty('--accent-bright', c.bright);
    rootStyle.setProperty('--theme-bright', c.bright);
    rootStyle.setProperty('--accent-rgb', rgb.join(', '));
    rootStyle.setProperty('--empty-icon-bg', 'rgba(' + rgb.join(', ') + ', 0.13)');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#121212' : '#f6f6f8');
    applyGridColumns();
  }

  function applyGridColumns() {
    var n = Number(State.settings.columnCount) || 4;
    if (n < 1 || n > 10) n = 4;
    document.documentElement.style.setProperty('--grid-cols', n);
  }

  function persistSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { Store.saveSettings(State.settings).catch(function () {}); }, 50);
  }

  function commitSettings() {
    clearTimeout(saveTimer);
    return Store.saveSettings(State.settings).catch(function () {});
  }

  /* ------------------------------------------------------------------ */
  /* URLs & object cache                                                 */
  /* ------------------------------------------------------------------ */
  function urlFor(key, blob) {
    var u = urlCache.get(key);
    if (!u) {
      u = URL.createObjectURL(blob);
      urlCache.set(key, u);
    }
    return u;
  }

  function revokeUrl(key) {
    var u = urlCache.get(key);
    if (u) {
      try { URL.revokeObjectURL(u); } catch (e) {}
      urlCache.delete(key);
    }
  }

  function revokeAllUrls(prefix) {
    var keys = [];
    urlCache.forEach(function (u, k) { if (!prefix || k.indexOf(prefix) === 0) keys.push(k); });
    keys.forEach(revokeUrl);
  }

  function imageUrlInUse(url) {
    var imgs = document.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      if (imgs[i].getAttribute('src') === url) return true;
    }
    return false;
  }

  /** Small in-memory cache of thumbnail blobs so rebuilding a view does not read IndexedDB again. */
  function cacheThumbBlob(id, blob) {
    if (!blob) return;
    if (thumbCache.has(id)) thumbCache.delete(id);
    thumbCache.set(id, blob);
    while (thumbCache.size > THUMB_CACHE_LIMIT) {
      var oldest = thumbCache.keys().next().value;
      thumbCache.delete(oldest);
      var url = urlCache.get('t:' + oldest);
      if (url && !imageUrlInUse(url)) revokeUrl('t:' + oldest);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Device media (Android MediaStore bridge: window.NativeMedia)        */
  /* ------------------------------------------------------------------ */
  var mediaResumeTimer = null;

  function nativeMedia() {
    if (window.NativeMedia && typeof window.NativeMedia.getAccess === 'function' && typeof window.NativeMedia.listMedia === 'function') return window.NativeMedia;
    return null;
  }

  function hasNativeMedia() { return !!nativeMedia(); }

  function isDeviceItem(item) { return !!(item && item.device); }

  function hasMediaSource(item) { return !!(item && (item.blob || isDeviceItem(item))); }

  /** URL served by the Android WebView interceptor: /__native/thumb|full/image|video/<MediaStore id> */
  function deviceSrc(item, variant) {
    return '/__native/' + (variant === 'thumb' ? 'thumb' : 'full') + '/' + (item.kind === 'video' ? 'video' : 'image') + '/' + encodeURIComponent(item.mediaId);
  }

  /** Fallback URL: Android decodes the image with its own decoder and serves a JPEG. */
  function deviceFallbackSrc(item, variant) {
    return '/__native/dec/' + (variant === 'thumb' ? 'thumb' : 'full') + '/image/' + encodeURIComponent(item.mediaId);
  }

  function editorFullUrl(item) {
    if (isDeviceItem(item)) return deviceSrc(item, 'full');
    if (Media.needsNative(item.name, item.mime)) return decodedIds.has(item.id) ? decodedUrl(item) : '';
    return item && item.blob ? urlFor('f:' + item.id, item.blob) : '';
  }

  /* ---- Native decoding for imported images the WebView cannot show ---- */
  var decodedIds = new Set();
  var decodeInflight = new Map();

  function decodedUrl(item) {
    return '/__native/decoded/' + encodeURIComponent(item.id) + '?v=' + encodeURIComponent(String(item.size || 0));
  }

  function bufferToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var parts = [];
    for (var i = 0; i < bytes.length; i += 0x6000) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + 0x6000))));
    }
    return btoa(parts.join(''));
  }

  /** Uploads one imported image to the Android decoder and returns its decoded URL. */
  function ensureNativeDecoded(item) {
    var nm = nativeMedia();
    if (!nm || !item || isDeviceItem(item) || !item.blob) return Promise.resolve(null);
    if (typeof nm.decodeBegin !== 'function' || typeof nm.decodeAppend !== 'function' || typeof nm.decodeFinish !== 'function') return Promise.resolve(null);
    if (decodedIds.has(item.id)) return Promise.resolve(decodedUrl(item));
    try {
      if (typeof nm.hasDecoded === 'function' && nm.hasDecoded(item.id)) {
        decodedIds.add(item.id);
        return Promise.resolve(decodedUrl(item));
      }
    } catch (e) { /* ignore */ }
    if (decodeInflight.has(item.id)) return decodeInflight.get(item.id);
    var task = (async function () {
      try {
        if (!nm.decodeBegin(item.id)) return null;
        var CHUNK = 384 * 1024;
        for (var off = 0; off < item.blob.size; off += CHUNK) {
          var slice = item.blob.slice(off, Math.min(item.blob.size, off + CHUNK));
          var buf = await slice.arrayBuffer();
          if (!nm.decodeAppend(item.id, bufferToBase64(buf))) return null;
        }
        if (!nm.decodeFinish(item.id, item.name || '', 2560)) return null;
        decodedIds.add(item.id);
        return decodedUrl(item);
      } catch (err) {
        return null;
      }
    })();
    decodeInflight.set(item.id, task);
    return task.then(function (url) {
      decodeInflight.delete(item.id);
      return url;
    }, function () {
      decodeInflight.delete(item.id);
      return null;
    });
  }

  function readDeviceAccess() {
    var nm = nativeMedia();
    if (!nm) return 'none';
    try { return String(nm.getAccess() || 'none'); } catch (e) { return 'none'; }
  }

  function saveDeviceFavs() {
    Store.setKV('deviceFavorites', Array.from(State.deviceFavs)).catch(function () {});
  }

  async function setItemsFavorite(items, fav) {
    var appItems = [];
    var favChanged = false;
    items.forEach(function (it) {
      it.favorite = !!fav;
      if (isDeviceItem(it)) {
        if (fav) State.deviceFavs.add(it.id); else State.deviceFavs.delete(it.id);
        favChanged = true;
      } else {
        appItems.push(it);
      }
    });
    if (favChanged) saveDeviceFavs();
    if (appItems.length) await Store.putItems(appItems);
  }

  function makeDeviceItem(row) {
    var kind = row.kind === 'video' ? 'video' : 'image';
    var mid = String(row.id);
    var id = 'dev:' + kind + ':' + mid;
    var album = String(row.album || '').trim() || (kind === 'video' ? 'Videos' : 'Pictures');
    var name = String(row.name || '').trim() || ((kind === 'video' ? 'video_' : 'IMG_') + mid + (kind === 'video' ? '.mp4' : '.jpg'));
    var date = Number(row.date) || Number(row.added) || 0;
    var added = Number(row.added) || date;
    var deviceDir = String(row.path || '').replace(/\\/g, '/');
    if (deviceDir && deviceDir.charAt(deviceDir.length - 1) !== '/') deviceDir += '/';
    var relPath = deviceDir ? deviceDir + name : ('/' + album + '/' + name);
    return {
      id: id,
      mediaId: mid,
      kind: kind,
      name: name,
      mime: row.mime || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
      size: Number(row.size) || 0,
      date: date,
      addedAt: added,
      album: album,
      favorite: State.deviceFavs.has(id),
      trashedAt: null,
      device: true,
      source: 'device',
      blob: null,
      width: Number(row.width) || 0,
      height: Number(row.height) || 0,
      duration: Number(row.duration) || 0,
      relPath: relPath,
      exifDate: Number(row.dateTaken) || 0,
      gps: (row.lat || row.lon) ? { lat: Number(row.lat) || 0, lon: Number(row.lon) || 0 } : null
    };
  }

  /** Loads every photo and video from the device MediaStore into memory (no copies stored). */
  async function loadDeviceMedia(opts) {
    opts = opts || {};
    var nm = nativeMedia();
    if (!nm) { State.media.access = 'none'; return false; }
    var access = readDeviceAccess();
    State.media.access = access;
    if (access === 'none') {
      if (State.media.loaded) {
        State.device = [];
        State.media.loaded = false;
        State.media.count = 0;
        rebuildIndex();
      }
      return false;
    }
    if (State.media.loading) return false;
    if (!opts.force && Date.now() - (State.media.lastLoad || 0) < 1200) return false;
    State.media.loading = true;
    State.media.lastLoad = Date.now();
    State.media.error = '';
    if (!opts.silent) {
      toast('Loading photos and videos from this device…', null, null, 1600);
      await nextFrame();
    }
    var rows;
    try {
      rows = JSON.parse(nm.listMedia() || '[]');
      if (!Array.isArray(rows)) rows = [];
    } catch (err) {
      State.media.loading = false;
      State.media.error = String((err && err.message) || err || 'load failed');
      if (!opts.silent) toast('Could not read device media');
      return false;
    }
    var device = [];
    var seen = new Set();
    rows.forEach(function (row) {
      if (!row || row.id == null) return;
      var it = makeDeviceItem(row);
      if (seen.has(it.id)) return;
      seen.add(it.id);
      device.push(it);
    });
    State.device = device;
    State.media.loaded = true;
    State.media.count = device.length;
    State.media.loading = false;
    if (access === 'full') {
      var changed = false;
      Array.from(State.deviceFavs).forEach(function (id) {
        if (!seen.has(id)) { State.deviceFavs.delete(id); changed = true; }
      });
      if (changed) saveDeviceFavs();
    }
    rebuildIndex();
    if (State.selection) {
      Array.from(State.selection.ids).forEach(function (id) { if (!State.byId.has(id)) State.selection.ids.delete(id); });
    }
    if (State.viewer) {
      State.viewer.list = State.viewer.list.filter(function (id) { return State.byId.has(id); });
      if (!State.viewer.list.length) { closeViewer(); return true; }
      if (State.viewer.index >= State.viewer.list.length) State.viewer.index = 0;
    }
    renderAll(true);
    if (opts.notify) {
      var pc = device.filter(function (i) { return i.kind === 'image'; }).length;
      var vc = device.length - pc;
      toast(device.length ? ('Showing ' + device.length + ' item' + (device.length === 1 ? '' : 's') + ' from this device (' + pc + ' photo' + (pc === 1 ? '' : 's') + ', ' + vc + ' video' + (vc === 1 ? '' : 's') + ')') : 'No photos or videos found on this device');
    }
    return true;
  }

  /** Removes device items from memory after they were deleted through the system dialog. */
  function removeDeviceItems(ids) {
    if (!ids || !ids.length) return 0;
    var set = new Set(ids);
    var before = State.device.length;
    State.device = State.device.filter(function (it) { return !set.has(it.id); });
    var favChanged = false;
    set.forEach(function (id) { if (State.deviceFavs.delete(id)) favChanged = true; });
    if (favChanged) saveDeviceFavs();
    rebuildIndex();
    State.media.count = State.device.length;
    if (State.selection) set.forEach(function (id) { State.selection.ids.delete(id); });
    if (State.viewer) {
      var curId = State.viewer.list[State.viewer.index];
      State.viewer.list = State.viewer.list.filter(function (id) { return State.byId.has(id); });
      if (!State.viewer.list.length) { closeViewer(); }
      else if (set.has(curId)) {
        if (State.viewer.index >= State.viewer.list.length) State.viewer.index = 0;
        viewerShow(State.viewer.index, { anim: 'fade' });
      }
    }
    return before - State.device.length;
  }

  /**
   * Opens the system delete confirmation for device items. `onDone(removedIds)` runs after
   * the user confirmed and the items were removed from the in-memory library.
   */
  function nativeMediaDelete(ids, onDone, silentToast) {
    var nm = nativeMedia();
    var devIds = (ids || []).filter(function (id) { return State.devById.has(id); });
    if (!devIds.length) { if (onDone) onDone([]); return false; }
    if (!nm || typeof nm.deleteMedia !== 'function') { toast('Deleting device items needs the Android app'); return false; }
    window.__galleryNativeDelete = function (ok, deletedIds) {
      delete window.__galleryNativeDelete;
      if (!ok) {
        toast('Delete cancelled');
        renderAll(true);
        return;
      }
      var list = Array.isArray(deletedIds) && deletedIds.length ? deletedIds : devIds;
      var removed = removeDeviceItems(list);
      renderAll(true);
      if (!silentToast) toast(removed === 1 ? 'Deleted from device' : removed + ' items deleted from device');
      if (onDone) { try { onDone(list); } catch (e) {} }
    };
    try {
      nm.deleteMedia(JSON.stringify(devIds));
    } catch (err) {
      delete window.__galleryNativeDelete;
      toast('Could not delete from device');
      return false;
    }
    return true;
  }

  async function requestMediaAccessFlow() {
    var nm = nativeMedia();
    if (!nm) {
      toast('Choose your photo folder to show all photos and videos', null, null, 2400);
      chooseFolder();
      return;
    }
    if (typeof nm.requestAccess !== 'function') { toast('All files access is not available'); return; }
    window.__galleryMediaAccess = async function (status) {
      delete window.__galleryMediaAccess;
      if (!State.ready) return;
      status = status || 'none';
      State.media.access = status;
      if (status === 'none') {
        renderAll(true);
        toast('Access denied — allow photos and videos to show your library', 'Settings', function () {
          try { if (nm.openSettings) nm.openSettings(); } catch (e) {}
        }, 5200);
        return;
      }
      await loadDeviceMedia({ silent: false, notify: true, force: true });
      if (status === 'partial') {
        toast('Limited access: only selected photos are shown. Tap “Allow all” for everything.', 'Allow all', function () { requestMediaAccessFlow(); }, 6000);
      }
    };
    try {
      toast('Waiting for permission…', null, null, 1400);
      nm.requestAccess();
    } catch (err) {
      delete window.__galleryMediaAccess;
      toast('Could not request access');
    }
  }

  function mediaAccessBannerHtml() {
    if (!hasNativeMedia() || State.media.access === 'full') return '';
    var partial = State.media.access === 'partial';
    return '<div class="access-banner">' +
      '<span class="mi">perm_media</span>' +
      '<div class="access-banner-text"><strong>' + (partial ? 'Limited photo access' : 'Show all photos & videos') + '</strong>' +
        (partial ? 'Allow all files access to see every photo and video on this device.' : 'Tap All files access and allow photos and videos to show everything on this device automatically.') +
      '</div>' +
      '<button class="access-banner-btn" type="button" data-action="request-media-access">' + (partial ? 'Allow all' : 'All files access') + '</button>' +
      '</div>';
  }

  function showAllFilesButton() {
    return !hasNativeMedia() || State.media.access !== 'full';
  }

  /* ------------------------------------------------------------------ */
  /* Data helpers                                                        */
  /* ------------------------------------------------------------------ */
  function rebuildIndex() {
    State.byId = new Map();
    State.devById = new Map();
    State.items.forEach(function (it) { State.byId.set(it.id, it); });
    State.device.forEach(function (it) { State.byId.set(it.id, it); State.devById.set(it.id, it); });
  }

  function liveItems() {
    var appLive = State.items.filter(function (i) { return !i.trashedAt; });
    if (!State.device.length) return appLive;
    return appLive.concat(State.device);
  }

  function trashedItems() {
    return State.items.filter(function (i) { return !!i.trashedAt; });
  }

  /* ------------------------------------------------------------------ */
  /* Hidden / project folders                                            */
  /* ------------------------------------------------------------------ */
  var HIDDEN_ALBUM_EXACT = /^(?:res|raw|layout|values|xml|anim|animator|color|colors|menu|menus|font|fonts|interpolator|navigation|transition|transitions|plurals?|arrays?|attrs?|styles?|dimens|strings?|themes?|assets?|addons?|textures?|sprites?|tilesets?|atlases?|atlas|sounds?|sfx|shaders?|scenes?|prefabs?|scripts?|src|lib|libs|vendor|node_modules|bower_components|build|dist|out|target|static|public|components?|icons?|iconsets?|brushes|buttons?|drawables?|mipmaps?|thumbnails?|cache|caches|temp|tmp|generated)$/i;
  var HIDDEN_ALBUM_PREFIX = /^(?:mipmap|drawable|values|layout|color|anim|font|navigation|menu|raw|xml|style|attr|dimen|string|theme|plural|array|interpolator|transition)[-_]/i;

  function albumNameLooksHidden(name) {
    var n = String(name || '').trim();
    if (!n) return false;
    if (n.charAt(0) === '.') return true;
    return HIDDEN_ALBUM_EXACT.test(n) || HIDDEN_ALBUM_PREFIX.test(n);
  }

  /** True when a media path sits inside a project or Android/Godot resource folder. */
  function pathLooksHidden(relPath) {
    var p = String(relPath || '').replace(/\\/g, '/');
    if (!p) return false;
    var segs = p.split('/').filter(Boolean);
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (seg.charAt(0) === '.') return true;
      if (HIDDEN_ALBUM_EXACT.test(seg) || HIDDEN_ALBUM_PREFIX.test(seg)) return true;
    }
    /* Nested folders under Documents are project/working folders rather than personal albums. */
    var docIdx = -1;
    for (var j = 0; j < segs.length; j++) {
      if (segs[j].toLowerCase() === 'documents') { docIdx = j; break; }
    }
    if (docIdx !== -1) {
      var after = segs.slice(docIdx + 1);
      if (after.length && /\.[a-z0-9]{2,5}$/i.test(after[after.length - 1])) after.pop();
      if (after.length >= 2) return true;
    }
    return false;
  }

  function albumBuckets() {
    var map = new Map();
    liveItems().forEach(function (it) {
      var key = it.album || 'Imports';
      var b = map.get(key);
      if (!b) { b = { name: key, items: [], pathHidden: false, latest: 0, cover: null }; map.set(key, b); }
      b.items.push(it);
      if ((it.date || 0) > b.latest) { b.latest = it.date || 0; b.cover = it; }
    });
    map.forEach(function (b) {
      /* Only mark the whole album hidden when every item lives in a project/resource path,
         so moving a single item into a normal album does not hide that album. */
      b.pathHidden = b.items.length > 0 && b.items.every(function (it) { return pathLooksHidden(it.relPath); });
    });
    return map;
  }

  function isAlbumHidden(name, bucket) {
    name = String(name || '');
    var manual = (State.settings.hiddenAlbums || []).indexOf(name) !== -1;
    if (manual) return true;
    if ((State.settings.shownAlbums || []).indexOf(name) !== -1) return false;
    if (albumNameLooksHidden(name)) return true;
    /* Camera and Screenshots always stay in their pinned slots unless hidden manually. */
    if (albumTopRank(name) < 2) return false;
    return !!(bucket && bucket.pathHidden);
  }

  function albumIsHidden(name) {
    var buckets = albumBuckets();
    return isAlbumHidden(name, buckets.get(name));
  }

  function albumIsAutoHidden(name, bucket) {
    if (albumNameLooksHidden(name)) return true;
    if (albumTopRank(name) < 2) return false;
    return !!(bucket && bucket.pathHidden);
  }

  /** Hides or shows an album. Showing an auto-detected folder records an override. */
  async function setAlbumHidden(name, hide) {
    var hidden = (State.settings.hiddenAlbums || []).filter(function (n) { return n !== name; });
    var shown = (State.settings.shownAlbums || []).filter(function (n) { return n !== name; });
    if (hide) {
      hidden.push(name);
    } else if (albumIsAutoHidden(name, albumBuckets().get(name))) {
      shown.push(name);
    }
    State.settings.hiddenAlbums = hidden;
    State.settings.shownAlbums = shown;
    await commitSettings();
  }

  function hiddenAlbumSet(buckets) {
    var map = buckets || albumBuckets();
    var set = new Set();
    map.forEach(function (b, name) { if (isAlbumHidden(name, b)) set.add(name); });
    return set;
  }

  /** Live items that are not inside a hidden folder (Photos, Videos, Favorites, search). */
  function visibleLiveItems() {
    var hidden = hiddenAlbumSet();
    var all = liveItems();
    if (!hidden.size) return all;
    return all.filter(function (it) { return !hidden.has(it.album || 'Imports'); });
  }

  function albumTopRank(name) {
    if (/^camera$/i.test(name)) return 0;
    if (/^screenshots?$/i.test(name)) return 1;
    return 2;
  }

  function sortItems(list, mode) {
    var copy = list.slice();
    copy.sort(function (a, b) {
      switch (mode) {
        case 'oldest': return a.date - b.date || a.name.localeCompare(b.name);
        case 'name_asc': return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        case 'name_desc': return b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' });
        case 'largest': return (b.size || 0) - (a.size || 0) || b.date - a.date;
        default: return b.date - a.date || a.name.localeCompare(b.name);
      }
    });
    return copy;
  }

  function dayKey(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  }

  function dateLabel(ts) {
    var d = new Date(ts || Date.now());
    var now = new Date();
    var a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var diff = Math.round((b - a) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function formatFullDate(ts) {
    return new Date(ts || Date.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatDateTime(ts) {
    var d = new Date(ts || Date.now());
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function groupsByDate(list, mode) {
    var sorted = sortItems(list, mode);
    var map = new Map();
    sorted.forEach(function (it) {
      var k = dayKey(it.date);
      if (!map.has(k)) map.set(k, { key: k, label: dateLabel(it.date), items: [] });
      map.get(k).items.push(it);
    });
    return Array.from(map.values());
  }

  function searchQuery() {
    return State.search.active ? String(State.search.query || '').trim().toLowerCase() : '';
  }

  function matchesSearch(item, q) {
    if (!q) return true;
    return String(item.name || '').toLowerCase().indexOf(q) !== -1 || String(item.album || '').toLowerCase().indexOf(q) !== -1;
  }

  function getAlbums(kind, opts) {
    opts = opts || {};
    var onlyHidden = !!opts.hidden;
    var buckets = albumBuckets();
    var hiddenSet = hiddenAlbumSet(buckets);
    var pins = State.settings.pinnedAlbums || [];
    var mode = State.settings.defaultSort;
    var covers = State.settings.albumCovers || {};
    var albums = [];
    buckets.forEach(function (b, name) {
      if (onlyHidden !== hiddenSet.has(name)) return;
      var items = kind ? b.items.filter(function (it) { return it.kind === kind; }) : b.items;
      if (!items.length) return;
      var latest = 0;
      items.forEach(function (it) { if ((it.date || 0) > latest) latest = it.date || 0; });
      var chosen = covers[name] ? items.filter(function (it) { return it.id === covers[name]; })[0] : null;
      albums.push({
        name: name,
        items: items,
        cover: chosen || sortItems(items, 'newest')[0],
        count: items.length,
        latest: latest,
        hidden: hiddenSet.has(name)
      });
    });
    albums.sort(function (a, b) {
      var ra = albumTopRank(a.name), rb = albumTopRank(b.name);
      if (ra !== rb) return ra - rb;
      var pa = pins.indexOf(a.name), pb = pins.indexOf(b.name);
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1;
        if (pb === -1) return -1;
        return pa - pb;
      }
      if (mode === 'name_asc') return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      if (mode === 'name_desc') return b.name.localeCompare(a.name, undefined, { sensitivity: 'base' });
      if (mode === 'oldest') return a.latest - b.latest || a.name.localeCompare(b.name);
      if (mode === 'largest') return b.count - a.count || a.name.localeCompare(b.name);
      return b.latest - a.latest || a.name.localeCompare(b.name);
    });
    return albums;
  }

  /** Visible items for the current route (what Select all, viewer navigation, and sharing operate on). */
  function currentVisibleItems() {
    var q = searchQuery();
    var route = State.route;
    if (route.name === 'album') {
      var list = liveItems().filter(function (i) { return i.album === route.album && matchesSearch(i, q); });
      return sortItems(list, State.settings.defaultSort);
    }
    if (route.name === 'favorites') {
      return sortItems(visibleLiveItems().filter(function (i) { return i.favorite && matchesSearch(i, q); }), State.settings.defaultSort);
    }
    if (route.name === 'trash') {
      return trashedItems().filter(function (i) { return matchesSearch(i, q); }).sort(function (a, b) { return (b.trashedAt || 0) - (a.trashedAt || 0); });
    }
    if (route.name === 'tabs') {
      if (route.tab === 'photos') return sortItems(visibleLiveItems().filter(function (i) { return matchesSearch(i, q); }), State.settings.defaultSort);
      if (route.tab === 'videos') return sortItems(visibleLiveItems().filter(function (i) { return i.kind === 'video' && matchesSearch(i, q); }), State.settings.defaultSort);
    }
    return [];
  }

  function routeAllIds() {
    var route = State.route;
    if (route.name === 'tabs' && route.tab === 'albums') return [];
    if (route.name === 'tabs' && route.tab === 'photos') return visibleLiveItems().filter(function (i) { return matchesSearch(i, searchQuery()); }).map(function (i) { return i.id; });
    return currentVisibleItems().map(function (i) { return i.id; });
  }

  function canSelectInRoute() {
    var route = State.route;
    if (route.name === 'tabs' && (route.tab === 'albums' || route.tab === 'settings')) return false;
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Tiles & lazy media loading                                          */
  /* ------------------------------------------------------------------ */
  function selectDot(selected) {
    return '<span class="select-dot">' + (selected ? mi('check') : '') + '</span>';
  }

  function videoBadge(item) {
    var dur = item.duration ? Media.formatDuration(item.duration) : '';
    return '<span class="video-badge"><span class="play-ring">' + mi('play_arrow') + '</span>' + (dur ? '<span class="video-duration">' + escHtml(dur) + '</span>' : '') + '</span>';
  }

  function mediaTile(item) {
    var isVideo = item.kind === 'video';
    var selected = !!(State.selection && State.selection.ids.has(item.id));
    var broken = !hasMediaSource(item);
    return '<button class="tile' + (selected ? ' is-selected' : '') + (broken ? ' is-broken' : '') + '" type="button" data-action="tile" data-id="' + esc(item.id) + '" data-media-id="' + esc(item.id) + '" data-longpress="1" aria-label="' + esc(item.name) + '">' +
      '<span class="tile-fallback mi">' + (isVideo ? 'movie' : 'image') + '</span>' +
      (isVideo && !broken ? videoBadge(item) : '') +
      (State.settings.showFilename && !State.selection ? '<span class="tile-name">' + escHtml(item.name) + '</span>' : '') +
      (State.selection && !broken ? selectDot(selected) : '') +
      '</button>';
  }

  function listRow(item) {
    var selected = !!(State.selection && State.selection.ids.has(item.id));
    var isVideo = item.kind === 'video';
    var meta = isVideo
      ? mi('play_circle') + '<span>' + escHtml(item.duration ? Media.formatDuration(item.duration) : 'Video') + '</span><span class="list-meta-dot">·</span><span>' + escHtml(Media.formatBytes(item.size)) + '</span>'
      : '<span>' + escHtml(item.width && item.height ? item.width + ' × ' + item.height : 'Photo') + '</span><span class="list-meta-dot">·</span><span>' + escHtml(Media.formatBytes(item.size)) + '</span>';
    return '<button class="list-row' + (selected ? ' is-selected' : '') + '" type="button" data-action="tile" data-id="' + esc(item.id) + '" data-longpress="1" aria-label="' + esc(item.name) + '">' +
      '<span class="list-thumb" data-media-id="' + esc(item.id) + '"><span class="tile-fallback mi">' + (isVideo ? 'movie' : 'image') + '</span></span>' +
      '<span class="list-info"><span class="list-name">' + escHtml(item.name) + '</span><span class="list-meta">' + meta + '</span></span>' +
      (State.selection ? selectDot(selected) : '') +
      '</button>';
  }

  function hydrateTiles(root) {
    if (tileObserver) { tileObserver.disconnect(); tileObserver = null; }
    if (loadQueue.length) {
      loadQueue.forEach(function (el) { el.dataset.queued = ''; });
      loadQueue = [];
    }
    var targets = $$('[data-media-id]', root).filter(function (el) {
      el.dataset.queued = '';
      return el.dataset.loaded !== '1' && el.dataset.loading !== '1';
    });
    if (!targets.length) return;
    if (!('IntersectionObserver' in window)) {
      targets.forEach(queueTileLoad);
      return;
    }
    tileObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        tileObserver.unobserve(en.target);
        queueTileLoad(en.target);
      });
    }, { root: mainEl, rootMargin: '100px 0px' });
    targets.forEach(function (el) { tileObserver.observe(el); });
  }

  function queueTileLoad(el) {
    if (el.dataset.loading === '1' || el.dataset.loaded === '1' || el.dataset.queued === '1') return;
    if (!el.isConnected || el.offsetParent === null) return;
    el.dataset.queued = '1';
    loadQueue.push(el);
    pumpLoadQueue();
  }

  function pumpLoadQueue() {
    while (loadActive < LOAD_LIMIT && loadQueue.length) {
      var el = loadQueue.shift();
      el.dataset.queued = '';
      if (!el.isConnected || el.offsetParent === null) continue;
      loadActive++;
      Promise.resolve(loadMediaInto(el)).catch(function () {}).then(function () {
        loadActive--;
        pumpLoadQueue();
      });
    }
  }

  function appendImage(host, src, fallbackSrc) {
    var img = new Image();
    var triedFallback = false;
    img.className = 'tile-el';
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.onload = function () {
      host.classList.add('is-loaded');
      host.dataset.loaded = '1';
      host.dataset.loading = '';
    };
    img.onerror = function () {
      if (fallbackSrc && !triedFallback) {
        triedFallback = true;
        img.src = fallbackSrc;
        return;
      }
      img.remove();
      host.classList.add('is-broken');
      host.dataset.loaded = '1';
      host.dataset.loading = '';
    };
    img.src = src;
    host.appendChild(img);
  }

  async function loadMediaInto(el) {
    if (el.dataset.loading === '1' || el.dataset.loaded === '1') return;
    var id = el.dataset.mediaId;
    if (!id) return;
    var item = State.byId.get(id);
    if (!item) { el.classList.add('is-broken'); el.dataset.loaded = '1'; return; }
    el.dataset.loading = '1';
    try {
      if (isDeviceItem(item)) {
        appendImage(el, deviceSrc(item, 'thumb'), item.kind === 'image' ? deviceFallbackSrc(item, 'thumb') : null);
        return;
      }
      if (!item.blob) { el.classList.add('is-broken'); el.dataset.loaded = '1'; el.dataset.loading = ''; return; }
      var thumbBlob = thumbCache.get(id);
      if (thumbBlob === undefined) {
        var thumb = await Store.getThumb(id).catch(function () { return null; });
        thumbBlob = thumb && thumb.blob ? thumb.blob : null;
        if (thumbBlob) cacheThumbBlob(id, thumbBlob);
      }
      var thumbUrl = thumbBlob ? urlFor('t:' + id, thumbBlob) : null;
      if (!thumbUrl && item.kind === 'image') {
        if (Media.needsNative(item.name, item.mime)) {
          var nativeUrl = await ensureNativeDecoded(item);
          if (nativeUrl) {
            if (State.settings.cachePreviews) {
              try {
                var resp = await fetch(nativeUrl);
                var decodedBlob = await resp.blob();
                var madeNative = await Media.createSquareThumb(decodedBlob);
                if (madeNative) {
                  Store.putThumb(id, madeNative).catch(function () {});
                  cacheThumbBlob(id, madeNative);
                  thumbUrl = urlFor('t:' + id, madeNative);
                }
              } catch (err) { /* fall back to the decoded full image */ }
            }
            if (!thumbUrl) thumbUrl = nativeUrl;
          }
        } else {
          if (State.settings.cachePreviews) {
            var made = await Media.createSquareThumb(item.blob);
            if (made) {
              Store.putThumb(id, made).catch(function () {});
              cacheThumbBlob(id, made);
              thumbUrl = urlFor('t:' + id, made);
            }
          }
          if (!thumbUrl) thumbUrl = urlFor('f:' + id, item.blob);
        }
      }
      if (thumbUrl) { appendImage(el, thumbUrl); return; }
      if (item.kind === 'video') {
        var videoSrc = null;
        if (Media.needsNativeVideo(item.name, item.mime)) {
          videoSrc = await ensureNativeDecoded(item);
          if (videoSrc && State.settings.cachePreviews) {
            try {
              var vresp = await fetch(videoSrc);
              var vblob = await vresp.blob();
              var vtN = await captureVideoThumb(vblob);
              if (vtN) {
                Store.putThumb(id, vtN).catch(function () {});
                cacheThumbBlob(id, vtN);
                appendImage(el, urlFor('t:' + id, vtN));
                return;
              }
            } catch (err) { /* fall back to the video element */ }
          }
          if (!videoSrc) { el.classList.add('is-broken'); el.dataset.loaded = '1'; el.dataset.loading = ''; return; }
        } else if (State.settings.cachePreviews) {
          var vt = await captureVideoThumb(item.blob);
          if (vt) {
            Store.putThumb(id, vt).catch(function () {});
            cacheThumbBlob(id, vt);
            appendImage(el, urlFor('t:' + id, vt));
            return;
          }
        }
        if (!videoSrc) videoSrc = urlFor('f:' + id, item.blob);
        var vid = document.createElement('video');
        vid.className = 'tile-el';
        vid.muted = true;
        vid.defaultMuted = true;
        vid.playsInline = true;
        vid.setAttribute('muted', '');
        vid.setAttribute('playsinline', '');
        vid.preload = 'metadata';
        vid.tabIndex = -1;
        vid.addEventListener('loadeddata', function () {
          try { vid.currentTime = Math.min(0.15, (vid.duration || 1) / 3); } catch (e) {}
          el.classList.add('is-loaded');
          el.dataset.loaded = '1';
          el.dataset.loading = '';
        }, { once: true });
        vid.addEventListener('error', function () {
          vid.remove();
          el.classList.add('is-broken');
          el.dataset.loaded = '1';
          el.dataset.loading = '';
        }, { once: true });
        vid.src = videoSrc;
        el.appendChild(vid);
        return;
      }
      el.classList.add('is-broken');
      el.dataset.loaded = '1';
      el.dataset.loading = '';
    } catch (err) {
      el.classList.add('is-broken');
      el.dataset.loaded = '1';
      el.dataset.loading = '';
    }
  }

  function captureVideoThumb(blob, max) {
    max = max || 420;
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(blob);
      var v = document.createElement('video');
      var done = false;
      var timer = setTimeout(function () { finish(null); }, 4500);
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { v.removeAttribute('src'); v.load(); } catch (e) {}
        URL.revokeObjectURL(url);
        resolve(result);
      }
      function draw() {
        if (done) return;
        if (!v.videoWidth || !v.videoHeight) { finish(null); return; }
        try {
          var side = Math.min(v.videoWidth, v.videoHeight);
          var sx = Math.floor((v.videoWidth - side) / 2);
          var sy = Math.floor((v.videoHeight - side) / 2);
          var c = document.createElement('canvas');
          c.width = max; c.height = max;
          var ctx = c.getContext('2d');
          if (!ctx) { finish(null); return; }
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(v, sx, sy, side, side, 0, 0, max, max);
          c.toBlob(function (out) { finish(out && out.size ? out : null); }, 'image/jpeg', 0.8);
        } catch (err) { finish(null); }
      }
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.addEventListener('loadeddata', function () {
        try { v.currentTime = Math.min(0.15, (v.duration || 1) / 3); } catch (e) { draw(); }
      });
      v.addEventListener('seeked', draw);
      v.addEventListener('error', function () { finish(null); });
      v.src = url;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Header / tabbar / selection bar                                     */
  /* ------------------------------------------------------------------ */
  function searchPlaceholder() {
    var r = State.route;
    if (r.name === 'album') return 'Search in ' + r.album;
    if (r.name === 'trash') return 'Search Trash';
    if (r.name === 'tabs' && r.tab === 'albums') return 'Search albums';
    if (r.name === 'tabs' && r.tab === 'videos') return 'Search videos';
    return 'Search photos and videos';
  }

  function tabHeaderActions() {
    var tab = State.route.tab;
    if (tab === 'settings') {
      return '<button class="icon-btn" type="button" data-action="open-trash" aria-label="Trash">' + mi('delete_outline') + '</button>' +
        '<button class="icon-btn" type="button" data-action="open-help" aria-label="Help">' + mi('help') + '</button>';
    }
    return '<button class="icon-btn" type="button" data-action="open-search" aria-label="Search">' + mi('search') + '</button>' +
      '<button class="icon-btn" type="button" data-action="open-camera" aria-label="Camera">' + mi('photo_camera') + '</button>' +
      (canSelectInRoute() ? '<button class="icon-btn" type="button" data-action="toggle-select-mode" aria-label="Select mode">' + (State.selection ? mi('check_box') : mi('check_box_outline_blank')) + '</button>' : '') +
      '<button class="icon-btn compact" type="button" data-action="open-main-menu" aria-label="More options">' + mi('more_vert') + '</button>';
  }

  function renderHeader() {
    var header = headerEl;
    header.className = 'app-header';
    var route = State.route;

    if (State.selection) {
      header.classList.add('selection');
      var count = State.selection.ids.size;
      var all = allVisibleSelected();
      header.innerHTML =
        '<button class="icon-btn back-btn" type="button" data-action="exit-selection" aria-label="Exit selection">' + mi('arrow_back') + '</button>' +
        '<h1 class="brand">Select</h1>' +
        '<div class="header-actions"><button class="icon-btn compact" type="button" data-action="open-selection-menu" aria-label="More options">' + mi('more_vert') + '</button></div>';
      return;
    }

    if (State.search.active) {
      header.classList.add('searching');
      header.innerHTML =
        '<button class="icon-btn back-btn" type="button" data-action="close-search" aria-label="Close search">' + mi('arrow_back') + '</button>' +
        '<div class="search-wrap">' +
          '<input id="search-input" class="search-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" placeholder="' + esc(searchPlaceholder()) + '" value="' + esc(State.search.query) + '" aria-label="Search">' +
          '<button class="search-clear" type="button" data-action="clear-search" aria-label="Clear search"' + (State.search.query ? '' : ' hidden') + '>' + mi('close') + '</button>' +
        '</div>';
      return;
    }

    if (route.name === 'album' || route.name === 'favorites') {
      var inGrid = State.albumLayout === 'grid';
      header.classList.add('sub');
      header.innerHTML =
        '<button class="icon-btn back-btn" type="button" data-action="go-back" aria-label="Back">' + mi('arrow_back') + '</button>' +
        '<h1 class="brand">' + escHtml(route.name === 'favorites' ? 'Favorites' : (route.album || '')) + '</h1>' +
        '<div class="header-actions">' +
          '<button class="icon-btn" type="button" data-action="open-search" aria-label="Search">' + mi('search') + '</button>' +
          '<button class="icon-btn" type="button" data-action="toggle-layout" aria-label="' + (inGrid ? 'List view' : 'Grid view') + '">' + mi(inGrid ? 'format_list_bulleted' : 'grid_view') + '</button>' +
          '<button class="icon-btn compact" type="button" data-action="open-album-menu" aria-label="More options">' + mi('more_vert') + '</button>' +
        '</div>';
      return;
    }

    if (route.name === 'trash') {
      header.classList.add('sub');
      header.innerHTML =
        '<button class="icon-btn back-btn" type="button" data-action="go-back" aria-label="Back">' + mi('arrow_back') + '</button>' +
        '<h1 class="brand">Trash</h1>' +
        '<div class="header-actions">' +
          '<button class="icon-btn" type="button" data-action="empty-trash" aria-label="Empty trash">' + mi('delete_sweep') + '</button>' +
          '<button class="icon-btn compact" type="button" data-action="open-trash-menu" aria-label="More options">' + mi('more_vert') + '</button>' +
        '</div>';
      return;
    }

    header.innerHTML = '<h1 class="brand">Gallery</h1><div class="header-actions">' + tabHeaderActions() + '</div>';
  }

  function renderTabbar() {
    var active = State.route.name === 'tabs' ? State.route.tab : State.lastTabsTab;
    tabbarEl.hidden = State.route.name !== 'tabs' || !!State.selection;
    if (tabbarEl.children.length !== TABS.length) {
      tabbarEl.innerHTML = TABS.map(function (t) {
        return '<button class="tab" type="button" data-action="tab" data-tab="' + t.id + '" aria-label="' + t.label + '">' +
          '<span class="tab-pill">' + mi(t.icon) + '</span>' +
          '<span class="tab-label">' + t.label + '</span>' +
          '</button>';
      }).join('');
    }
    var changed = lastTabActive !== active;
    lastTabActive = active;
    Array.prototype.forEach.call(tabbarEl.children, function (tab) {
      var on = tab.dataset.tab === active;
      tab.classList.toggle('active', on);
      if (on) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
      if (on && changed) {
        tab.classList.remove('tab-pop');
        void tab.offsetWidth;
        tab.classList.add('tab-pop');
        if (tabPopTimer) clearTimeout(tabPopTimer);
        tabPopTimer = setTimeout(function () {
          tabPopTimer = null;
          tab.classList.remove('tab-pop');
        }, 520);
      }
    });
  }

  function renderSelectionBar() {
    var s = State.selection;
    if (!s) { selectionBarEl.hidden = true; selectionBarEl.innerHTML = ''; return; }
    selectionBarEl.hidden = false;
    var trashMode = s.context === 'trash';
    var dim = s.ids.size ? '' : ' dim';
    function act(action, icon, label, cls) {
      return '<button class="sel-action' + (cls || '') + '" type="button" data-action="' + action + '"><span class="mi">' + icon + '</span><span>' + label + '</span></button>';
    }
    if (trashMode) {
      selectionBarEl.innerHTML =
        act('restore-selected', 'restore_from_trash', 'Restore', dim) +
        act('delete-selected-forever', 'delete_forever', 'Delete', dim + ' danger');
    } else {
      selectionBarEl.innerHTML =
        act('share-selected', 'share', 'Share', dim) +
        act('favorite-selected', 'favorite', 'Favorite', dim) +
        act('delete-selected', 'delete', 'Delete', dim + ' danger');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Main views                                                          */
  /* ------------------------------------------------------------------ */
  function emptyStateHtml(kind) {
    var map = {
      photos: { icon: 'photo_library', title: 'No photos or videos yet', desc: 'Allow all files access to show every photo and video on this device, or choose a folder to start your gallery.' },
      videos: { icon: 'smart_display', title: 'No videos yet', desc: 'Allow all files access to show every video on this device, or choose a folder.' },
      albums: { icon: 'photo_album', title: 'No albums yet', desc: 'Albums are created automatically from your device photos and videos. Allow all files access to show everything at once.' },
      trash: { icon: 'delete_outline', title: 'Trash is empty', desc: 'Items you delete will appear here before they are permanently removed.' }
    };
    var cfg = map[kind] || map.photos;
    var allFilesBtn = showAllFilesButton()
      ? '<button class="btn btn-primary" type="button" data-action="request-media-access"><span class="mi">perm_media</span>All files access</button>'
      : '';
    var actions = kind === 'trash'
      ? '<div class="empty-actions"><button class="btn btn-ghost" type="button" data-action="go-back"><span class="mi">arrow_back</span>Back to Gallery</button></div>'
      : '<div class="empty-actions">' +
          allFilesBtn +
          '<button class="btn ' + (allFilesBtn ? 'btn-ghost' : 'btn-primary') + '" type="button" data-action="choose-folder"><span class="mi">folder_open</span>Choose folder</button>' +
          '<button class="btn btn-ghost" type="button" data-action="pick-files"><span class="mi">add_photo_alternate</span>Select files</button>' +
        '</div>' +
        '<div class="empty-privacy"><span class="mi">lock</span>Your media stays private on this device</div>';
    return '<div class="empty-state">' +
      '<div class="empty-art"><span class="mi">' + cfg.icon + '</span></div>' +
      '<h2 class="empty-title">' + cfg.title + '</h2>' +
      '<p class="empty-desc">' + cfg.desc + '</p>' +
      actions +
      '</div>';
  }

  function noResultsHtml() {
    var q = State.search.query || '';
    return '<div class="empty-state">' +
      '<div class="empty-art"><span class="mi">search</span></div>' +
      '<h2 class="empty-title">No results found</h2>' +
      '<p class="empty-desc">Nothing matches “' + escHtml(q) + '”. Try a different name or clear the search.</p>' +
      '<div class="empty-actions"><button class="btn btn-ghost" type="button" data-action="clear-search"><span class="mi">close</span>Clear search</button></div>' +
      '</div>';
  }

  function renderMediaView(tab) {
    var banner = mediaAccessBannerHtml();
    var all = visibleLiveItems();
    if (tab === 'videos') all = all.filter(function (i) { return i.kind === 'video'; });
    if (!all.length) return banner + emptyStateHtml(tab === 'videos' ? 'videos' : 'photos');
    var q = searchQuery();
    var list = all.filter(function (i) { return matchesSearch(i, q); });
    if (!list.length) return banner + noResultsHtml();
    if (tab === 'videos') {
      var videoAlbums = getAlbums('video').filter(function (a) { return !q || a.name.toLowerCase().indexOf(q) !== -1; });
      return banner + albumCardsView(videoAlbums, true);
    }
    var groups = groupsByDate(list, State.settings.defaultSort);
    return banner + groups.map(function (g) {
      return '<section class="date-group"><h2 class="date-header">' + escHtml(g.label) + '</h2><div class="media-grid">' + g.items.map(mediaTile).join('') + '</div></section>';
    }).join('');
  }

  function albumCardHtml(album, videoOnly) {
    var pins = State.settings.pinnedAlbums || [];
    var pinned = !videoOnly && pins.indexOf(album.name) !== -1;
    var cover = album.cover;
    return '<button class="album-card' + (album.hidden ? ' hidden-album-card' : '') + '" type="button" data-action="open-album" data-album="' + esc(album.name) + '" data-longpress="1" aria-label="' + esc(album.name + ' (' + album.count + ')') + '">' +
      '<span class="album-cover" data-media-id="' + (cover ? esc(cover.id) : '') + '">' +
        '<span class="tile-fallback mi">' + (videoOnly ? 'smart_display' : 'photo_library') + '</span>' +
        (album.hidden && !videoOnly ? '<span class="hidden-badge">' + mi('lock') + '</span>' : '') +
        (pinned ? '<span class="pin-badge">' + Icons.pinGlyph() + '</span>' : '') +
      '</span>' +
      '<span class="album-name">' + escHtml(album.name) + ' <span class="album-count">(' + album.count + ')</span></span>' +
      '</button>';
  }

  function albumCardsView(albums, videoOnly) {
    var favs = videoOnly ? [] : visibleLiveItems().filter(function (i) { return i.favorite; });
    var favCard = '';
    if (favs.length) {
      var fc = sortItems(favs, 'newest')[0];
      favCard = '<button class="album-card fav-card" type="button" data-action="open-favorites" aria-label="Favorites (' + favs.length + ')">' +
        '<span class="album-cover" data-media-id="' + (fc ? esc(fc.id) : '') + '">' +
          '<span class="tile-fallback mi">favorite</span>' +
        '</span>' +
        '<span class="album-name">Favorites <span class="album-count">(' + favs.length + ')</span></span>' +
        '</button>';
    }
    var trashCard = '';
    var tq = searchQuery();
    if (!videoOnly) {
      var trashCount = trashedItems().length;
      if (trashCount > 0 && (!tq || 'trash'.indexOf(tq) !== -1)) {
        trashCard = '<button class="album-card trash-card" type="button" data-action="open-trash" aria-label="Trash (' + trashCount + ')">' +
          '<span class="album-cover trash-cover">' +
            '<span class="tile-fallback mi">delete_outline</span>' +
          '</span>' +
          '<span class="album-name">Trash <span class="album-count">(' + trashCount + ')</span></span>' +
          '</button>';
      }
    }
    var cards = albums.map(function (album) { return albumCardHtml(album, videoOnly); }).join('') + favCard + trashCard;
    return '<div class="album-view"><div class="album-grid">' + cards + '</div></div>';
  }

  function hiddenSectionHtml() {
    if (searchQuery()) return '';
    var hiddenAlbums = getAlbums(null, { hidden: true });
    if (!hiddenAlbums.length) return '';
    if (!State.hiddenRevealed) {
      return '<section class="hidden-section" aria-label="Hidden folders">' +
        '<div class="hidden-head"><span class="hidden-head-title">' + mi('lock') + '<span>Hidden</span></span></div>' +
        '<button class="hidden-lock-card" type="button" data-action="reveal-hidden">' +
          '<span class="hidden-lock-icon">' + mi('visibility') + '</span>' +
          '<span class="hidden-lock-text">' +
            '<span class="hidden-lock-title">Show hidden photos and videos</span>' +
            '<span class="hidden-lock-desc">Project and private folders stay locked until you tap here</span>' +
          '</span>' +
        '</button>' +
        '</section>';
    }
    return '<section class="hidden-section is-revealed" aria-label="Hidden folders">' +
      '<div class="hidden-head">' +
        '<span class="hidden-head-title">' + mi('lock_open') + '<span>Hidden</span></span>' +
        '<button class="hidden-relock" type="button" data-action="lock-hidden">' + mi('lock') + '<span>Hide again</span></button>' +
      '</div>' +
      '<div class="album-grid hidden-grid">' + hiddenAlbums.map(function (a) { return albumCardHtml(a, false); }).join('') + '</div>' +
      '</section>';
  }

  function renderAlbumsView() {
    var banner = mediaAccessBannerHtml();
    var liveCount = visibleLiveItems().length;
    var trashCount = trashedItems().length;
    var hiddenHtml = hiddenSectionHtml();
    if (!liveCount && !trashCount) return banner + emptyStateHtml('albums') + hiddenHtml;
    var q = searchQuery();
    var albums = getAlbums().filter(function (a) { return !q || a.name.toLowerCase().indexOf(q) !== -1; });
    var trashVisible = trashCount > 0 && (!q || 'trash'.indexOf(q) !== -1);
    if (!albums.length && !trashVisible) return banner + noResultsHtml() + hiddenHtml;
    return banner + albumCardsView(albums, false) + hiddenHtml;
  }

  function renderAlbumView(name) {
    var all = liveItems().filter(function (i) { return i.album === name; });
    if (!all.length) {
      return '<div class="empty-state">' +
        '<div class="empty-art"><span class="mi">photo_album</span></div>' +
        '<h2 class="empty-title">This album is empty</h2>' +
        '<p class="empty-desc">Its photos and videos may have been deleted or moved to Trash.</p>' +
        '<div class="empty-actions"><button class="btn btn-ghost" type="button" data-action="go-back"><span class="mi">arrow_back</span>Back to Albums</button></div>' +
        '</div>';
    }
    var q = searchQuery();
    var items = sortItems(all.filter(function (i) { return matchesSearch(i, q); }), State.settings.defaultSort);
    if (!items.length) return noResultsHtml();
    if (State.albumLayout === 'list') {
      return '<div class="album-content"><div class="media-list">' + items.map(listRow).join('') + '</div></div>';
    }
    return '<div class="album-content"><div class="media-grid dense">' + items.map(mediaTile).join('') + '</div></div>';
  }

  function renderFavoritesView() {
    var all = visibleLiveItems().filter(function (i) { return i.favorite; });
    if (!all.length) {
      return '<div class="empty-state">' +
        '<div class="empty-art"><span class="mi">favorite_border</span></div>' +
        '<h2 class="empty-title">No favorites yet</h2>' +
        '<p class="empty-desc">Tap the heart on a photo or video to keep it here.</p>' +
        '<div class="empty-actions"><button class="btn btn-ghost" type="button" data-action="go-back"><span class="mi">arrow_back</span>Back to Albums</button></div>' +
        '</div>';
    }
    var q = searchQuery();
    var items = sortItems(all.filter(function (i) { return matchesSearch(i, q); }), State.settings.defaultSort);
    if (!items.length) return noResultsHtml();
    if (State.albumLayout === 'list') {
      return '<div class="album-content"><div class="media-list">' + items.map(listRow).join('') + '</div></div>';
    }
    return '<div class="album-content"><div class="media-grid dense">' + items.map(mediaTile).join('') + '</div></div>';
  }

  function trashNotice() {
    var days = State.settings.trashRetentionDays;
    return '<div class="trash-note"><span>Trash items will be removed after ' + days + ' ' + (days === 1 ? 'day' : 'days') + '.</span></div>';
  }

  function renderTrashView() {
    var all = trashedItems().sort(function (a, b) { return (b.trashedAt || 0) - (a.trashedAt || 0); });
    if (!all.length) return '<div class="trash-view">' + trashNotice() + '<div class="trash-empty">No items</div></div>';
    var q = searchQuery();
    var items = all.filter(function (i) { return matchesSearch(i, q); });
    if (!items.length) return '<div class="trash-view">' + trashNotice() + noResultsHtml() + '</div>';
    return '<div class="trash-view">' + trashNotice() + '<div class="media-grid trash-grid">' + items.map(function (item) {
      var selected = !!(State.selection && State.selection.ids.has(item.id));
      return '<button class="tile trash-tile' + (selected ? ' is-selected' : '') + (item.blob ? '' : ' is-broken') + '" type="button" data-action="tile" data-id="' + esc(item.id) + '" data-media-id="' + esc(item.id) + '" data-longpress="1" aria-label="' + esc(item.name) + '">' +
        '<span class="tile-fallback mi">' + (item.kind === 'video' ? 'movie' : 'image') + '</span>' +
        (item.kind === 'video' && item.blob ? videoBadge(item) : '') +
        (State.selection && item.blob ? selectDot(selected) : '') +
        '</button>';
    }).join('') + '</div></div>';
  }

  /* ------------------------------------------------------------------ */
  /* Settings view                                                       */
  /* ------------------------------------------------------------------ */
  function sRowToggle(key, title, desc, on, cls) {
    return '<button class="s-row' + (desc ? ' has-desc' : '') + (cls ? ' ' + cls : '') + '" type="button" data-action="setting-toggle" data-key="' + key + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '">' +
      '<span class="s-text"><span class="s-title">' + esc(title) + '</span>' + (desc ? '<span class="s-desc">' + esc(desc) + '</span>' : '') + '</span>' +
      '<span class="switch' + (on ? ' on' : '') + '" aria-hidden="true"><span class="switch-thumb"></span></span>' +
      '</button>';
  }

  function sRowValue(key, title, valueHtml) {
    return '<button class="s-row" type="button" data-action="setting-open" data-key="' + key + '">' +
      '<span class="s-text"><span class="s-title">' + esc(title) + '</span></span>' + valueHtml + '</button>';
  }

  function sRowSub(key, title, sub) {
    return '<button class="s-row' + (sub ? ' has-desc' : '') + '" type="button" data-action="setting-open" data-key="' + key + '">' +
      '<span class="s-text"><span class="s-title">' + esc(title) + '</span>' + (sub ? '<span class="s-desc">' + esc(sub) + '</span>' : '') + '</span></button>';
  }

  function renderSettings() {
    var s = State.settings;
    var tc = currentThemeColor();
    var cacheLabel = Media.formatCacheSize(State.cache ? State.cache.size : 0);
    var dis = ' disabled aria-disabled="true"';
    return '<div class="settings-view">' +
      '<button class="adfree-row" type="button" data-action="open-adfree">' +
        '<span class="adfree-text"><span class="adfree-title">Ad-Free Experience</span><span class="adfree-desc">No ads, no trackers, no subscriptions</span></span>' +
        '<span class="adfree-btn" aria-hidden="true">' + Icons.crownVip() + '</span>' +
      '</button>' +

      '<h2 class="section-head">Theme</h2>' +
      sRowValue('themeMode', 'Theme Mode', '<span class="s-value">' + THEME_LABELS[s.themeMode] + '</span>') +
      sRowValue('themeColor', 'Theme Color', '<span class="color-dot" style="background:' + tc.bright + '"></span>') +

      '<h2 class="section-head">File Operations</h2>' +
      sRowToggle('trashEnabled', 'Trash', "After an item is deleted, it's moved to Trash automatically", s.trashEnabled, 'row-trash') +
      sRowValue('trashRetentionDays', 'Trash File Retention Period', '<span class="s-value">' + s.trashRetentionDays + ' ' + (Number(s.trashRetentionDays) === 1 ? 'day' : 'days') + '</span>') +
      '<button class="s-row has-desc" type="button" data-action="open-trash"><span class="s-text"><span class="s-title">Open Trash</span><span class="s-desc">' + (trashedItems().length ? trashedItems().length + ' item' + (trashedItems().length === 1 ? '' : 's') + ' in Trash — restore or delete forever' : 'Trash is empty — deleted items you added will appear here') + '</span></span><span class="mi s-row-ico">delete_outline</span></button>' +
      sRowSub('excludeFolders', 'Exclude Folders', "Select folders you don't want to scan") +

      '<h2 class="section-head">Videos</h2>' +
      sRowToggle('rememberProgress', 'Remember the last playback progress', '', s.rememberProgress) +
      sRowValue('videoLoop', 'Video Loop', '<span class="s-value">' + (LOOP_LABELS[s.videoLoop] || 'Loop All') + '</span>') +
      sRowValue('fastForwardSeconds', 'Change Fast Forward Time', '<span class="s-value">' + (s.fastForwardSeconds || 10) + ' sec</span>') +

      '<h2 class="section-head">Display</h2>' +
      sRowSub('defaultSort', 'Default Sort Mode', '') +
      sRowSub('initialScreen', 'Initial Screen', SCREEN_LABELS[s.initialScreen] || 'Albums') +
      sRowToggle('maxBrightness', 'Maximum brightness when view', '', s.maxBrightness) +
      sRowToggle('showFilename', 'Show filename', 'Display item names on thumbnails', s.showFilename) +

      '<h2 class="section-head">Slideshow</h2>' +
      sRowSub('slideshowInterval', 'Slideshow Interval', s.slideshowInterval + ' sec') +
      sRowSub('slideshowTransition', 'Slideshow Transition', TRANSITION_LABELS[s.slideshowTransition] || 'Fade') +
      sRowToggle('slideshowRandom', 'Slideshow Random Play', '', s.slideshowRandom) +

      '<h2 class="section-head">Cache</h2>' +
      sRowToggle('cachePreviews', 'Cache previews', 'Cache previews to speed up next loading', s.cachePreviews) +
      '<button class="s-row" type="button" data-action="setting-open" data-key="clearCache"><span class="s-text"><span class="s-title">Clear cache</span></span><span class="s-value">' + cacheLabel + '</span></button>' +

      '<h2 class="section-head">About</h2>' +
      '<button class="s-row" type="button" data-action="setting-open" data-key="privacyPolicy"><span class="s-text"><span class="s-title">Privacy Policy</span></span></button>' +
      '<button class="s-row" type="button" data-action="setting-open" data-key="help"><span class="s-text"><span class="s-title">Help &amp; Tips</span></span></button>' +
      sRowSub('appVersion', 'App Version', 'v' + APP_VERSION) +
      '</div>';
  }

  /* ------------------------------------------------------------------ */
  /* Main render / chrome                                                */
  /* ------------------------------------------------------------------ */
  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function animateViewIn(prevKind, newKind, prevKey, newKey) {
    if (prefersReducedMotion() || !mainEl.animate) return;
    var dx = 0, dy = 0;
    if (newKind === 'album' && prevKind !== 'album') dx = 26;
    else if (newKind === 'trash' && prevKind !== 'trash') dx = 26;
    else if (newKind === 'tabs' && (prevKind === 'album' || prevKind === 'trash')) dx = -18;
    else if (newKind === 'tabs' && prevKind === 'tabs') dy = 8;
    else if (newKind === 'album' && prevKind === 'album') dy = 4;
    try {
      mainEl.animate(
        [{ opacity: 0, transform: 'translate3d(' + dx + 'px,' + dy + 'px,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }],
        { duration: 290, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' }
      );
    } catch (e) {}
    var nodes = $$('.tile, .album-card, .list-row, .trash-note, .empty-state', currentPane || mainEl).slice(0, 24);
    nodes.forEach(function (el, i) {
      if (!el.animate) return;
      try {
        el.animate(
          [{ opacity: 0, transform: 'translateY(9px) scale(0.985)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
          { duration: 280, delay: Math.min(i, 14) * 16, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' }
        );
      } catch (e2) {}
    });
  }

  function viewKeyFor(route) {
    if (route.name === 'album') return 'album:' + route.album + ':' + State.albumLayout;
    if (route.name === 'favorites') return 'favorites:' + State.albumLayout;
    if (route.name === 'trash') return 'trash';
    if (route.tab === 'albums') return 'tabs:albums:' + (State.hiddenRevealed ? 'revealed' : 'locked');
    return 'tabs:' + route.tab;
  }

  function invalidateTabCache(keepPane) {
    tabViewCache.forEach(function (pane) {
      if (pane !== keepPane) pane.remove();
    });
    tabViewCache.clear();
    if (keepPane) keepPane.__cacheKey = '';
  }

  function createPane(html) {
    var pane = document.createElement('div');
    pane.className = 'view-pane';
    pane.innerHTML = html;
    return pane;
  }

  function cacheTabPane(key, pane) {
    pane.__cacheKey = key;
    tabViewCache.delete(key);
    tabViewCache.set(key, pane);
    while (tabViewCache.size > 5) {
      var evictKey = null;
      tabViewCache.forEach(function (p, k) {
        if (evictKey === null && p !== currentPane && p !== pane) evictKey = k;
      });
      if (evictKey === null) break;
      tabViewCache.get(evictKey).remove();
      tabViewCache.delete(evictKey);
    }
  }

  function showPane(pane) {
    if (currentPane && currentPane !== pane) {
      currentPane.hidden = true;
      if (!currentPane.__cacheKey) currentPane.remove();
    }
    if (!pane.parentNode) mainEl.appendChild(pane);
    pane.hidden = false;
    currentPane = pane;
  }

  function renderMain(keepScroll) {
    var prevTop = mainEl.scrollTop;
    var route = State.route;
    var key = viewKeyFor(route);
    var cacheable = route.name === 'tabs';
    if (keepScroll) invalidateTabCache(currentPane);
    var pane = cacheable ? tabViewCache.get(key) : null;
    if (pane) {
      /* Reuse the tab view built earlier: show it again instead of building it from zero. */
      tabViewCache.delete(key);
      tabViewCache.set(key, pane);
    } else {
      var html;
      if (route.name === 'album') html = renderAlbumView(route.album);
      else if (route.name === 'favorites') html = renderFavoritesView();
      else if (route.name === 'trash') html = renderTrashView();
      else if (route.tab === 'settings') html = renderSettings();
      else if (route.tab === 'albums') html = renderAlbumsView();
      else html = renderMediaView(route.tab);
      pane = createPane(html);
      if (cacheable) cacheTabPane(key, pane);
    }
    showPane(pane);
    mainEl.scrollTop = keepScroll ? prevTop : 0;
    hydrateTiles(pane);
    if (State.ready && key !== lastViewKey) {
      animateViewIn(lastViewKind, route.name === 'tabs' ? 'tabs' : route.name, lastViewKey, key);
    }
    lastViewKey = key;
    lastViewKind = route.name === 'tabs' ? 'tabs' : route.name;
  }

  function renderAll(keepScroll) {
    renderHeader();
    renderTabbar();
    renderSelectionBar();
    document.body.classList.toggle('no-tabbar', State.route.name !== 'tabs');
    document.body.classList.toggle('selection-mode', !!State.selection);
    document.body.classList.toggle('viewer-open', !!State.viewer);
    renderMain(keepScroll !== false);
    if (State.search.active) {
      var inp = $('#search-input');
      if (inp && document.activeElement !== inp) {
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
      }
    }
  }

  function renderMainOnly() {
    renderMain(true);
  }

  /* ------------------------------------------------------------------ */
  /* Progress dialog                                                     */
  /* ------------------------------------------------------------------ */
  function showProgress(title, detail, indeterminate) {
    progressRoot.hidden = false;
    progressRoot.innerHTML = '<div class="progress-card" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<span class="spinner"></span>' +
      '<div class="progress-title">' + esc(title) + '</div>' +
      '<p class="progress-detail">' + escHtml(detail || '') + '</p>' +
      '<div class="progress-track"><div class="progress-fill' + (indeterminate ? ' indeterminate' : '') + '" style="width:' + (indeterminate ? '100' : '0') + '%"></div></div>' +
      '<button class="progress-cancel" type="button" data-action="cancel-import">Cancel</button>' +
      '</div>';
  }

  function updateProgress(done, total, name) {
    if (progressRoot.hidden) return;
    var detail = progressRoot.querySelector('.progress-detail');
    var fill = progressRoot.querySelector('.progress-fill');
    if (detail) detail.textContent = done + ' of ' + total + (name ? ' · ' + name : '');
    if (fill) {
      fill.classList.remove('indeterminate');
      fill.style.width = Math.round((done / Math.max(1, total)) * 100) + '%';
    }
  }

  function setProgressDetail(text) {
    if (progressRoot.hidden) return;
    var detail = progressRoot.querySelector('.progress-detail');
    if (detail) detail.textContent = text;
  }

  function hideProgress() {
    progressRoot.hidden = true;
    progressRoot.innerHTML = '';
  }

  /* ------------------------------------------------------------------ */
  /* Media metadata readers                                              */
  /* ------------------------------------------------------------------ */
  function readImageSize(blob) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      var done = false;
      var timer = setTimeout(function () { finish(null); }, 4000);
      function finish(res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve(res);
      }
      img.onload = function () { finish({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 }); };
      img.onerror = function () { finish(null); };
      img.src = url;
    });
  }

  function readVideoMeta(blob) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(blob);
      var v = document.createElement('video');
      var done = false;
      var timer = setTimeout(function () { finish(null); }, 4000);
      function finish(res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { v.removeAttribute('src'); v.load(); } catch (e) {}
        URL.revokeObjectURL(url);
        resolve(res);
      }
      v.preload = 'metadata';
      v.muted = true;
      v.addEventListener('loadedmetadata', function () {
        finish({ duration: isFinite(v.duration) ? v.duration : 0, width: v.videoWidth || 0, height: v.videoHeight || 0 });
      });
      v.addEventListener('error', function () { finish(null); });
      v.src = url;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Import                                                              */
  /* ------------------------------------------------------------------ */
  function toast(message, actionLabel, actionFn, duration) {
    var root = $('#toast-root');
    var el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<span class="toast-text"></span>' + (actionLabel ? '<button class="toast-action" type="button"></button>' : '');
    el.querySelector('.toast-text').textContent = message;
    function dismiss() {
      if (!el.parentNode) return;
      el.classList.add('out');
      setTimeout(function () { el.remove(); }, 210);
    }
    if (actionLabel) {
      var btn = el.querySelector('.toast-action');
      btn.textContent = actionLabel;
      btn.addEventListener('click', function () { dismiss(); if (actionFn) actionFn(); });
    }
    root.appendChild(el);
    while (root.children.length > 3) root.firstElementChild.remove();
    setTimeout(dismiss, duration || 3200);
  }

  async function processFiles(entries) {
    if (!entries.length) { toast('No photos or videos found'); return; }
    State.cancelImport = false;
    showProgress('Adding media', '0 of ' + entries.length, false);
    var existing = new Set(State.items.map(function (i) { return i.id; }));
    var addedCount = 0, skipped = 0, unsupported = 0, failed = 0;
    var storageError = false;
    var pending = [];
    var lastYield = performance.now();
    var accepted = entries.length;

    function flush() {
      if (!pending.length) return Promise.resolve();
      var batch = pending.splice(0, pending.length);
      return Store.putItems(batch).catch(function () {
        failed += batch.length;
        addedCount = Math.max(0, addedCount - batch.length);
        var badIds = new Set(batch.map(function (b) { return b.id; }));
        batch.forEach(function (b) { State.byId.delete(b.id); });
        State.items = State.items.filter(function (i) { return !badIds.has(i.id); });
        storageError = true;
      });
    }

    for (var idx = 0; idx < entries.length; idx++) {
      if (State.cancelImport) break;
      var ent = entries[idx];
      var file = ent.file;
      var kind = Media.kindFromName(file.name, file.type);
      if (!kind) { unsupported++; continue; }
      var album = ent.album || 'Imports';
      var id = Media.hash([file.name, file.size, file.lastModified, album].join('|'));
      if (existing.has(id) || State.byId.has(id)) { skipped++; continue; }
      existing.add(id);
      var now = Date.now();
      var item = {
        id: id,
        name: file.name,
        kind: kind,
        mime: Media.mimeFromName(file.name, file.type),
        size: file.size,
        date: file.lastModified || now,
        album: album,
        favorite: false,
        trashedAt: null,
        addedAt: now,
        source: ent.source || 'import',
        blob: file,
        width: 0, height: 0, duration: 0,
        rootId: ent.rootId || null,
        relPath: ent.relPath || file.name
      };
      try {
        if (kind === 'image') {
          if (Media.needsNative(item.name, item.mime)) {
            try {
              var exifN = await Media.readExif(file);
              if (exifN) {
                if (exifN.orientation) item.orientation = exifN.orientation;
                if (exifN.date) { item.exifDate = exifN.date; item.date = exifN.date; }
                if (exifN.lat != null && exifN.lon != null) item.gps = { lat: exifN.lat, lon: exifN.lon };
              }
            } catch (err) { /* metadata is optional */ }
          } else {
            var dims = await readImageSize(file);
            if (dims) { item.width = dims.w; item.height = dims.h; }
            try {
              var exif = await Media.readExif(file);
              if (exif) {
                if (exif.orientation) item.orientation = exif.orientation;
                if (exif.date) { item.exifDate = exif.date; item.date = exif.date; }
                if (exif.lat != null && exif.lon != null) item.gps = { lat: exif.lat, lon: exif.lon };
              }
            } catch (err) { /* metadata is optional */ }
          }
        } else {
          var vm = await readVideoMeta(file);
          if (vm) { item.duration = vm.duration || 0; item.width = vm.width || 0; item.height = vm.height || 0; }
        }
      } catch (err) { /* keep item even if metadata fails */ }
      pending.push(item);
      State.byId.set(item.id, item);
      State.items.push(item);
      addedCount++;
      if (pending.length >= 10) await flush();
      if (performance.now() - lastYield > 36) {
        updateProgress(idx + 1, accepted, file.name);
        await nextFrame();
        lastYield = performance.now();
      }
    }
    await flush();
    hideProgress();
    State.byId = new Map();
    State.items.forEach(function (it) { State.byId.set(it.id, it); });
    invalidateTabCache(currentPane);
    renderAll(false);
    if (State.viewer) { /* viewer stays as-is */ }

    if (storageError && !State.cancelImport) {
      toast(failed + ' item' + (failed === 1 ? '' : 's') + ' could not be saved. Storage may be full.');
    } else if (State.cancelImport) {
      toast('Import stopped — ' + addedCount + ' item' + (addedCount === 1 ? '' : 's') + ' added');
    } else if (addedCount) {
      var tail = skipped ? ' · ' + skipped + ' duplicate' + (skipped === 1 ? '' : 's') + ' skipped' : '';
      toast(addedCount + ' item' + (addedCount === 1 ? '' : 's') + ' added' + tail);
    } else if (skipped) {
      toast('Already in your gallery — ' + skipped + ' duplicate' + (skipped === 1 ? '' : 's') + ' skipped');
    } else {
      toast('No new photos or videos found');
    }
  }

  function excludedSet() {
    var set = new Set();
    (State.settings.excludeFolders || []).forEach(function (name) { set.add(String(name).toLowerCase()); });
    return set;
  }

  async function scanHandleFiles(dirHandle, rootId) {
    var files = [];
    var excluded = excludedSet();
    State.cancelImport = false;
    showProgress('Scanning folder', dirHandle.name || '', true);

    async function walk(handle, relParts) {
      if (State.cancelImport) return;
      var album = relParts.length ? relParts[relParts.length - 1] : (dirHandle.name || 'Imports');
      var relPrefix = relParts.join('/').toLowerCase();
      if (excluded.has(album.toLowerCase()) || (relPrefix && excluded.has(relPrefix))) return;
      var entries = [];
      try {
        for await (var pair of handle.entries()) entries.push(pair);
      } catch (err) { return; }
      entries.sort(function (a, b) { return a[0].localeCompare(b[0]); });
      for (var i = 0; i < entries.length; i++) {
        if (State.cancelImport) return;
        var name = entries[i][0];
        var entry = entries[i][1];
        if (!name || name.charAt(0) === '.') continue;
        if (entry.kind === 'directory') {
          if (excluded.has(name.toLowerCase())) continue;
          await walk(entry, relParts.concat(name));
        } else if (entry.kind === 'file') {
          var kind = Media.kindFromName(name, '');
          if (!kind) continue;
          try {
            var file = await entry.getFile();
            if (!Media.kindFromName(file.name, file.type)) continue;
            files.push({ file: file, album: album, relPath: relParts.concat(file.name).join('/'), rootId: rootId || null, source: 'folder' });
            if (files.length % 6 === 0) {
              setProgressDetail(files.length + ' files found…');
              await nextFrame();
            }
          } catch (err) { /* unreadable file */ }
        }
      }
    }

    try {
      await walk(dirHandle, []);
    } catch (err) { console.warn('Folder scan failed', err); }

    if (State.cancelImport) { hideProgress(); State.cancelImport = false; toast('Scan cancelled'); return []; }
    return files;
  }

  async function importDirectoryHandle(dirHandle, opts) {
    opts = opts || {};
    var rootId = opts.rootId || null;
    if (!rootId) {
      rootId = Media.hash('root|' + dirHandle.name + '|' + Date.now());
      try {
        await Store.putRoot({ id: rootId, name: dirHandle.name, handle: dirHandle, addedAt: Date.now() });
        State.roots = await Store.getRoots();
      } catch (err) { /* handle may not be persistable; still import */ }
    }
    var files = await scanHandleFiles(dirHandle, rootId);
    if (!files.length) {
      hideProgress();
      if (!State.cancelImport) toast('No photos or videos found in this folder');
      State.cancelImport = false;
      return;
    }
    if (State.cancelImport) { hideProgress(); State.cancelImport = false; return; }
    await processFiles(files);
  }

  async function chooseFolder() {
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        var handle = await window.showDirectoryPicker({ id: 'gallery-media', mode: 'read' });
        await importDirectoryHandle(handle, {});
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        /* SecurityError / NotSupportedError / TypeError → use the input fallback below */
      }
    }
    var input = $('#folder-picker');
    input.value = '';
    input.click();
  }

  async function handleFolderInput(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var excluded = excludedSet();
    var entries = [];
    files.forEach(function (file) {
      var rel = file.webkitRelativePath || file.name;
      var parts = rel.split('/').filter(Boolean);
      var dirs = parts.slice(0, -1);
      var blocked = dirs.some(function (d) { return d.charAt(0) === '.' || excluded.has(d.toLowerCase()); });
      if (blocked) return;
      if (!Media.kindFromName(file.name, file.type)) return;
      var album = dirs.length >= 2 ? dirs[dirs.length - 1] : (dirs[0] || 'Imports');
      entries.push({ file: file, album: album, relPath: rel, source: 'folder' });
    });
    await processFiles(entries);
  }

  async function handleFileInput(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var entries = [];
    files.forEach(function (file) {
      if (!Media.kindFromName(file.name, file.type)) return;
      entries.push({ file: file, album: 'Imports', relPath: file.name, source: 'import' });
    });
    await processFiles(entries);
  }

  function openCamera() {
    var input = $('#camera-picker');
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function handleCameraInput(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var entries = [];
    files.forEach(function (file) {
      var now = Date.now();
      var extMatch = /\.([a-z0-9]+)$/i.exec(file.name || '');
      var ext = extMatch ? '.' + extMatch[1].toLowerCase() : (file.type === 'image/png' ? '.png' : '.jpg');
      var d = new Date(now);
      var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '_' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
      var name = 'IMG_' + stamp + ext;
      var wrapped;
      try { wrapped = new File([file], name, { type: file.type || 'image/jpeg', lastModified: now }); }
      catch (err) { wrapped = file; }
      entries.push({ file: wrapped, album: 'Camera', relPath: name, source: 'camera' });
    });
    await processFiles(entries);
  }

  async function rescanRoots() {
    toast('Scanning, please wait…');
    var roots = State.roots || [];
    if (!roots.length) { toast('No saved folders to rescan. Choose a folder first.'); return; }
    var any = false;
    for (var i = 0; i < roots.length; i++) {
      var root = roots[i];
      if (!root.handle) continue;
      try {
        if (root.handle.queryPermission) {
          var perm = await root.handle.queryPermission({ mode: 'read' });
          if (perm !== 'granted' && root.handle.requestPermission) perm = await root.handle.requestPermission({ mode: 'read' });
          if (perm !== 'granted') continue;
        }
        any = true;
        await importDirectoryHandle(root.handle, { rootId: root.id });
      } catch (err) { console.warn('Rescan failed', err); }
    }
    if (!any) toast('Saved folders need permission again. Choose the folder to re-add it.');
  }

  /* ------------------------------------------------------------------ */
  /* Trash & permanent delete                                            */
  /* ------------------------------------------------------------------ */
  async function trashItems(ids, opts) {
    opts = opts || {};
    /* Device items are never stored in the local library — they are deleted through the system dialog instead. */
    ids = (ids || []).filter(function (id) { var it = State.byId.get(id); return it && !isDeviceItem(it); });
    if (!ids.length) return 0;
    if (!State.settings.trashEnabled) {
      var doDelete = async function () {
        await permanentlyDelete(ids);
        renderAll();
        toast(ids.length + ' item' + (ids.length === 1 ? '' : 's') + ' deleted');
      };
      if (opts.confirm === false) { await doDelete(); return ids.length; }
      confirmSheet({
        title: 'Delete permanently?',
        message: ids.length === 1 ? 'This item will be permanently deleted. This cannot be undone.' : ids.length + ' items will be permanently deleted. This cannot be undone.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: doDelete
      });
      return 0;
    }
    var now = Date.now();
    var updates = [];
    ids.forEach(function (id) {
      var it = State.byId.get(id);
      if (it && !it.trashedAt) { it.trashedAt = now; updates.push(it); }
    });
    if (!updates.length) return 0;
    await Store.putItems(updates);
    if (!opts.silent) {
      var undoIds = updates.map(function (it) { return it.id; });
      toast(updates.length + ' item' + (updates.length === 1 ? '' : 's') + ' moved to Trash', 'Undo', function () { restoreItems(undoIds); });
    }
    return updates.length;
  }

  async function restoreItems(ids) {
    if (!ids || !ids.length) return 0;
    var updates = [];
    ids.forEach(function (id) {
      var it = State.byId.get(id);
      if (it && it.trashedAt) { it.trashedAt = null; updates.push(it); }
    });
    if (!updates.length) return 0;
    await Store.putItems(updates);
    renderAll();
    toast(updates.length + ' item' + (updates.length === 1 ? '' : 's') + ' restored');
    return updates.length;
  }

  async function permanentlyDelete(ids) {
    ids = (ids || []).filter(function (id) { var it = State.byId.get(id); return it && !isDeviceItem(it); });
    if (!ids.length) return 0;
    await Store.deleteItems(ids);
    ids.forEach(function (id) {
      revokeUrl('f:' + id);
      revokeUrl('t:' + id);
      thumbCache.delete(id);
      State.byId.delete(id);
    });
    var set = new Set(ids);
    State.items = State.items.filter(function (i) { return !set.has(i.id); });
    return ids.length;
  }

  async function purgeExpiredTrash() {
    var days = Number(State.settings.trashRetentionDays) || 60;
    var cutoff = Date.now() - days * 86400000;
    var expired = trashedItems().filter(function (i) { return i.trashedAt && i.trashedAt < cutoff; }).map(function (i) { return i.id; });
    if (!expired.length) return;
    await permanentlyDelete(expired);
    if (State.viewer) {
      State.viewer.list = State.viewer.list.filter(function (id) { return State.byId.has(id); });
      if (!State.viewer.list.length) closeViewer();
      else { if (State.viewer.index >= State.viewer.list.length) State.viewer.index = 0; }
    }
    if (State.selection) {
      expired.forEach(function (id) { State.selection.ids.delete(id); });
    }
    renderAll();
    toast(expired.length + ' expired trash item' + (expired.length === 1 ? ' was' : 's were') + ' removed');
  }

  /* ------------------------------------------------------------------ */
  /* Sheets & dialogs                                                    */
  /* ------------------------------------------------------------------ */
  var sheetCloseTimer = null;

  function revealSheet(root) {
    var token = State.sheet;
    if (!token) return;
    requestAnimationFrame(function () { if (State.sheet === token) root.classList.add('open'); });
    setTimeout(function () {
      if (State.sheet === token && !root.hidden) root.classList.add('open');
    }, 70);
  }

  function openSheet(opts) {
    var root = sheetRoot;
    if (sheetCloseTimer) { clearTimeout(sheetCloseTimer); sheetCloseTimer = null; }
    var wasOpen = root.classList.contains('open') && !root.hidden;
    root.classList.remove('dialog-mode', 'popup-mode');
    root.hidden = false;
    root.innerHTML = '<div class="sheet-scrim" data-action="close-sheet"></div>' +
      '<div class="sheet-panel" role="dialog" aria-modal="true" aria-label="' + esc(opts.title || 'Options') + '">' +
        '<div class="sheet-handle"></div>' +
        (opts.title ? '<h2 class="sheet-title">' + escHtml(opts.title) + '</h2>' : '') +
        (opts.subtitle ? '<p class="sheet-subtitle">' + opts.subtitle + '</p>' : '') +
        (opts.body ? '<div class="sheet-body">' + opts.body + '</div>' : '') +
        (opts.actions ? '<div class="sheet-actions">' + opts.actions + '</div>' : '') +
      '</div>';
    State.sheet = {};
    root.classList.remove('open');
    void root.offsetWidth;
    if (wasOpen) root.classList.add('open');
    else revealSheet(root);
  }

  function closeSheet() {
    if (!State.sheet) return;
    var closing = State.sheet;
    State.sheet = null;
    if (closing.onClose) { try { closing.onClose(); } catch (e) {} }
    sheetRoot.classList.remove('open');
    if (sheetCloseTimer) clearTimeout(sheetCloseTimer);
    sheetCloseTimer = setTimeout(function () {
      sheetCloseTimer = null;
      if (!sheetRoot.classList.contains('open')) {
        sheetRoot.hidden = true;
        sheetRoot.innerHTML = '';
        sheetRoot.classList.remove('dialog-mode', 'popup-mode');
      }
    }, 230);
  }

  function openDialog(opts) {
    var root = sheetRoot;
    if (sheetCloseTimer) { clearTimeout(sheetCloseTimer); sheetCloseTimer = null; }
    root.hidden = false;
    root.classList.remove('popup-mode');
    root.classList.add('dialog-mode');
    root.innerHTML = '<div class="dialog-scrim" data-action="close-sheet"></div>' +
      '<div class="md-dialog" role="dialog" aria-modal="true" aria-label="' + esc(opts.title || 'Options') + '">' +
        (opts.title ? '<h2 class="md-dialog-title">' + escHtml(opts.title) + '</h2>' : '') +
        '<div class="md-dialog-body">' + (opts.body || '') + '</div>' +
      '</div>';
    State.sheet = {};
    root.classList.remove('open');
    revealSheet(root);
  }

  function openPopup(opts) {
    var root = sheetRoot;
    if (sheetCloseTimer) { clearTimeout(sheetCloseTimer); sheetCloseTimer = null; }
    root.hidden = false;
    root.classList.remove('dialog-mode');
    root.classList.add('popup-mode');
    root.innerHTML = '<div class="popup-scrim' + (opts.dim ? ' dim' : '') + '" data-action="close-sheet"></div>' +
      '<div class="popup-menu ' + (opts.menuClass || '') + '" role="menu" aria-label="' + esc(opts.title || 'Menu') + '">' +
        (opts.title ? '<div class="popup-title">' + escHtml(opts.title) + '</div>' : '') +
        opts.items.map(function (it) {
          return '<button class="popup-item' + (it.danger ? ' danger' : '') + (it.selected ? ' selected' : '') + '" type="button" role="menuitem" data-action="popup-pick" data-value="' + esc(it.value) + '">' + escHtml(it.label) + '</button>';
        }).join('') +
      '</div>';
    State.sheet = { popup: true, onPopupPick: opts.onPick };
    root.classList.remove('open');
    revealSheet(root);
  }

  function confirmSheet(opts) {
    openSheet({
      title: opts.title,
      subtitle: escHtml(opts.message || ''),
      actions: '<button class="sheet-btn ghost" type="button" data-action="close-sheet">' + escHtml(opts.cancelLabel || 'Cancel') + '</button>' +
        '<button class="sheet-btn ' + (opts.danger ? 'danger' : 'filled') + '" type="button" data-action="sheet-confirm">' + escHtml(opts.confirmLabel || 'OK') + '</button>'
    });
    State.sheet.onConfirm = opts.onConfirm;
  }

  function menuBtn(value, iconHtml, label, desc, cls) {
    return '<button class="opt-btn' + (cls ? ' ' + cls : '') + '" type="button" data-action="menu-pick" data-value="' + esc(value) + '">' +
      '<span class="menu-ico">' + iconHtml + '</span>' +
      '<span class="opt-label">' + escHtml(label) + (desc ? '<span class="opt-desc">' + escHtml(desc) + '</span>' : '') + '</span>' +
      '</button>';
  }

  function sortLabel(v) {
    for (var i = 0; i < SORT_OPTIONS.length; i++) if (SORT_OPTIONS[i].value === v) return SORT_OPTIONS[i].label;
    return SORT_OPTIONS[0].label;
  }

  function openOptionSheet(key, title, options) {
    var cur = String(State.settings[key]);
    var body = options.map(function (o) {
      var sel = String(o.value) === cur;
      return '<button class="md-option' + (sel ? ' selected' : '') + '" type="button" data-action="sheet-option" data-value="' + esc(o.value) + '">' +
        '<span class="md-option-label">' + escHtml(o.label) + (o.desc ? '<span class="md-option-desc">' + escHtml(o.desc) + '</span>' : '') + '</span>' +
        '<span class="opt-check mi">check</span>' +
        '</button>';
    }).join('');
    openDialog({ title: title, body: body });
    State.sheet.onPick = async function (val) {
      if (key === 'columnCount') State.settings[key] = Number(val) || 3;
      else if (key === 'trashRetentionDays' || key === 'slideshowInterval' || key === 'fastForwardSeconds') State.settings[key] = Number(val) || State.settings[key];
      else State.settings[key] = val;
      await commitSettings();
      if (key === 'themeMode') applyTheme();
      if (key === 'columnCount') applyGridColumns();
      if (key === 'trashRetentionDays') await purgeExpiredTrash();
      renderAll();
    };
  }

  function openSortSheet() {
    openOptionSheet('defaultSort', 'Sort by', SORT_OPTIONS);
  }

  function openColorSheet() {
    var cur = currentThemeColor().bright.toLowerCase();
    var body = '<div class="color-grid">' + THEME_COLORS.map(function (c) {
      var sel = c.bright.toLowerCase() === cur;
      return '<button class="swatch' + (sel ? ' selected' : '') + '" type="button" data-action="pick-color" data-color="' + c.bright + '" style="background:' + c.bright + ';color:' + c.bright + '" aria-label="' + esc(c.name) + '">' + mi('check') + '</button>';
    }).join('') + '</div>';
    openSheet({ title: 'Theme Color', subtitle: 'Choose an accent color for buttons, switches, and highlights.', body: body });
    State.sheet.onPick = async function (val) {
      State.settings.themeColor = val;
      await commitSettings();
      applyTheme();
      renderAll();
    };
  }

  function openMainMenu() {
    var tab = State.route.tab;
    var body = '';
    if (hasNativeMedia()) {
      if (State.media.access === 'full') body += menuBtn('media-refresh', mi('refresh'), 'Refresh device media', State.media.count + ' photo' + (State.media.count === 1 ? '' : 's') + ' and videos on this device');
      else if (State.media.access === 'partial') body += menuBtn('media-access', mi('perm_media'), 'All files access', 'Limited access — allow all photos and videos');
      else body += menuBtn('media-access', mi('perm_media'), 'All files access', 'Show all photos and videos on this device');
    } else {
      body += menuBtn('media-access', mi('perm_media'), 'All files access', 'Choose your photo folder to show everything');
    }
    if (tab === 'photos' || tab === 'videos') body += menuBtn('select', mi('check_box_outline_blank'), 'Select', 'Choose multiple items');
    body += menuBtn('sort', mi('sort'), tab === 'albums' ? 'Sort albums' : 'Sort by', 'Current: ' + sortLabel(State.settings.defaultSort));
    var favCount = visibleLiveItems().filter(function (i) { return i.favorite; }).length;
    if (favCount) body += menuBtn('favorites', mi('favorite'), 'Favorites', favCount + ' favorite item' + (favCount === 1 ? '' : 's'));
    body += menuBtn('choose-folder', mi('folder_open'), 'Choose folder', 'Scan a folder and its subfolders');
    body += menuBtn('pick-files', mi('add_photo_alternate'), 'Select files', 'Add photos and videos from this device');
    if (State.roots.length) body += menuBtn('rescan', mi('refresh'), 'Rescan saved folders', State.roots.length + ' saved folder' + (State.roots.length === 1 ? '' : 's'));
    body += menuBtn('help', mi('help'), 'Help & tips', 'How to use Gallery');
    openSheet({ title: tab === 'albums' ? 'Albums' : (tab === 'videos' ? 'Videos' : 'Photos'), body: body });
    State.sheet.onMenuPick = async function (val) {
      if (val === 'media-access') requestMediaAccessFlow();
      else if (val === 'media-refresh') loadDeviceMedia({ silent: false, notify: true, force: true });
      else if (val === 'select') enterSelection([], 'media');
      else if (val === 'sort') openSortSheet();
      else if (val === 'favorites') openFavorites();
      else if (val === 'choose-folder') chooseFolder();
      else if (val === 'pick-files') pickFiles();
      else if (val === 'rescan') rescanRoots();
      else if (val === 'help') openHelp();
    };
  }

  function openAlbumMenu() {
    var isFav = State.route.name === 'favorites';
    var name = isFav ? 'Favorites' : State.route.album;
    var pinned = !isFav && (State.settings.pinnedAlbums || []).indexOf(name) !== -1;
    var hidden = !isFav && albumIsHidden(name);
    var count = liveItems().filter(function (i) { return isFav ? i.favorite : i.album === name; }).length;
    var body = menuBtn('select', mi('check_box_outline_blank'), 'Select items', 'Choose multiple items to share or delete') +
      menuBtn('sort', mi('sort'), 'Sort by', 'Current: ' + sortLabel(State.settings.defaultSort));
    if (!isFav) body += menuBtn('pin', mi('keep'), pinned ? 'Unpin from top' : 'Pin to top', pinned ? 'Show with recent albums' : 'Keep this album at the top of Albums') +
      menuBtn('visibility', mi(hidden ? 'visibility' : 'visibility_off'), hidden ? 'Show album' : 'Hide album', hidden ? 'Show this album in Albums again' : 'Move this album to the Hidden section') +
      menuBtn('delete', mi('delete_outline'), 'Delete album', 'Move all ' + count + ' item' + (count === 1 ? '' : 's') + ' to Trash', 'danger');
    openSheet({ title: name, body: body });
    State.sheet.onMenuPick = async function (val) {
      if (val === 'select') enterSelection([], 'media');
      else if (val === 'sort') openSortSheet();
      else if (val === 'pin' && !isFav) {
        var pins = State.settings.pinnedAlbums || [];
        if (pinned) pins = pins.filter(function (p) { return p !== name; });
        else pins = [name].concat(pins);
        State.settings.pinnedAlbums = pins;
        await commitSettings();
        renderAll();
        toast(pinned ? 'Album unpinned' : 'Album pinned to top');
      } else if (val === 'visibility' && !isFav) {
        await setAlbumHidden(name, !hidden);
        if (!hidden) {
          State.hiddenRevealed = false;
          State.lastTabsTab = 'albums';
          State.route = { name: 'tabs', tab: 'albums' };
          history.replaceState({ route: State.route }, '');
          invalidateTabCache(currentPane);
          renderAll(false);
          toast('Album hidden');
        } else {
          renderAll(true);
          toast('Album shown');
        }
      } else if (val === 'delete' && !isFav) {
        deleteAlbumFlow(name);
      }
    };
  }

  function openTrashMenu() {
    var items = trashedItems();
    var body = '';
    if (items.length) {
      body += menuBtn('select-all', mi('select_all'), 'Select all items', items.length + ' item' + (items.length === 1 ? '' : 's') + ' in Trash');
      body += menuBtn('restore-all', mi('restore_from_trash'), 'Restore all', 'Move everything back to your gallery');
      body += menuBtn('empty', mi('delete_forever'), 'Empty Trash', 'Permanently delete all trashed items', 'danger');
    }
    body += menuBtn('help', mi('help'), 'Help & tips', 'How Trash and retention work');
    openSheet({ title: 'Trash', body: body });
    State.sheet.onMenuPick = async function (val) {
      if (val === 'select-all') { enterSelection(currentVisibleItems().map(function (i) { return i.id; }), 'trash'); }
      else if (val === 'restore-all') { await restoreItems(trashedItems().map(function (i) { return i.id; })); }
      else if (val === 'empty') { confirmEmptyTrash(); }
      else if (val === 'help') openHelp();
    };
  }

  function confirmEmptyTrash() {
    var ids = trashedItems().map(function (i) { return i.id; });
    if (!ids.length) { toast('Trash is already empty'); return; }
    confirmSheet({
      title: 'Empty Trash?',
      message: 'Permanently delete ' + ids.length + ' item' + (ids.length === 1 ? '' : 's') + '? This cannot be undone.',
      confirmLabel: 'Delete all',
      danger: true,
      onConfirm: async function () {
        await permanentlyDelete(ids);
        if (State.viewer) {
          State.viewer.list = State.viewer.list.filter(function (id) { return State.byId.has(id); });
          if (!State.viewer.list.length) closeViewer();
        }
        if (State.selection) { State.selection.ids.clear(); }
        renderAll();
        toast('Trash emptied');
      }
    });
  }

  function openExcludeSheet() {
    var counts = new Map();
    State.items.forEach(function (i) { counts.set(i.album, (counts.get(i.album) || 0) + 1); });
    var names = Array.from(counts.keys()).sort(function (a, b) { return a.localeCompare(b, undefined, { sensitivity: 'base' }); });
    var temp = new Set(State.settings.excludeFolders || []);
    openSheet({
      title: 'Exclude Folders',
      subtitle: 'Folders you select will be skipped on future scans. ' + (State.settings.trashEnabled ? 'Items already imported from them are moved to Trash.' : 'Items already imported from them stay in your library.'),
      body: '<div class="folder-list" id="folder-list"></div>',
      actions: '<button class="sheet-btn ghost" type="button" data-action="close-sheet">Cancel</button>' +
        '<button class="sheet-btn filled" type="button" data-action="exclude-save">Save</button>'
    });
    State.sheet.tempExclude = temp;
    State.sheet.renderFolders = function () {
      var host = $('#folder-list');
      if (!host) return;
      if (!names.length) { host.innerHTML = '<p class="sheet-subtitle" style="padding-top:4px">No folders have been added yet. Add media first, then choose folders to skip here.</p>'; return; }
      host.innerHTML = names.map(function (name) {
        var checked = temp.has(name);
        return '<button class="folder-opt' + (checked ? ' checked' : '') + '" type="button" data-action="folder-toggle" data-folder="' + esc(name) + '">' +
          '<span class="folder-name">' + escHtml(name) + '</span>' +
          '<span class="folder-count">' + (counts.get(name) || 0) + ' item' + (counts.get(name) === 1 ? '' : 's') + '</span>' +
          '<span class="check-box">' + mi('check') + '</span>' +
          '</button>';
      }).join('');
    };
    State.sheet.renderFolders();
    State.sheet.onSaveExclude = async function () {
      var prev = new Set(State.settings.excludeFolders || []);
      var next = Array.from(temp);
      State.settings.excludeFolders = next;
      await commitSettings();
      var newly = next.filter(function (n) { return !prev.has(n); });
      var ids = liveItems().filter(function (i) { return newly.indexOf(i.album) !== -1; }).map(function (i) { return i.id; });
      if (ids.length) {
        if (State.settings.trashEnabled) {
          await trashItems(ids, { silent: true });
          toast(ids.length + ' item' + (ids.length === 1 ? '' : 's') + ' in excluded folders moved to Trash');
        } else {
          toast('Excluded folders updated. ' + ids.length + ' existing item' + (ids.length === 1 ? ' stays' : 's stay') + ' because Trash is off.');
        }
      } else {
        toast('Excluded folders updated');
      }
      renderAll();
    };
  }

  async function openClearCache() {
    var stats = await Store.thumbStats();
    var label = Media.formatCacheSize(stats.size);
    confirmSheet({
      title: 'Clear cache?',
      message: stats.count
        ? 'This removes ' + stats.count + ' cached preview' + (stats.count === 1 ? '' : 's') + ' (' + label + '). Your photos and videos will not be deleted; previews are rebuilt as needed.'
        : 'There are no cached previews to remove right now.',
      confirmLabel: stats.count ? 'Clear' : 'OK',
      danger: false,
      onConfirm: async function () {
        var nm = nativeMedia();
        var clearedNative = false;
        try {
          if (nm && typeof nm.clearThumbCache === 'function') { nm.clearThumbCache(); clearedNative = true; }
        } catch (e) {}
        decodedIds.clear();
        if (stats.count) {
          thumbCache.clear();
          revokeAllUrls('t:');
          await Store.clearThumbs();
          State.cache = { count: 0, size: 0 };
          document.querySelectorAll('[data-media-id]').forEach(function (el) {
            el.classList.remove('is-loaded', 'is-broken');
            el.dataset.loaded = ''; el.dataset.loading = '';
            Array.prototype.slice.call(el.querySelectorAll('.tile-el')).forEach(function (c) { c.remove(); });
          });
          renderAll(true);
        }
        if (stats.count || clearedNative) toast('Cache cleared');
      }
    });
  }

  function openPrivacy() {
    var sections = [
      ['Your media stays on your device', 'Gallery reads the photos and videos you choose directly from your device storage. Nothing is uploaded, synced, or shared with anyone. There are no accounts and no analytics.'],
      ['Local storage', 'Your settings, pinned albums, album covers, playback progress, and preview thumbnails are saved in the app’s local storage on this device. Uninstalling the app or clearing its data removes them.'],
      ['Permissions', 'Gallery asks for Photos and videos access (All files access) only when you tap “All files access”, so it can show every photo and video saved on this device. You can also add media manually through the system folder or file picker, and the camera opens only when you take a photo. The Android app declares no internet permission.'],
      ['No ads, no tracking', 'Gallery contains no advertising SDKs, trackers, or third-party network requests. The app works fully offline.'],
      ['Your choices', 'You can clear cached previews in Settings, empty Trash at any time, or remove the app to delete all locally stored data.']
    ];
    openSheet({
      title: 'Privacy Policy',
      subtitle: 'Effective December 2026 · Gallery v' + APP_VERSION,
      body: '<div class="help-list">' + sections.map(function (s) {
        return '<div class="help-item"><p class="help-q">' + escHtml(s[0]) + '</p><p class="help-a">' + escHtml(s[1]) + '</p></div>';
      }).join('') + '</div>',
      actions: '<button class="sheet-btn filled" type="button" data-action="close-sheet">Close</button>'
    });
  }

  function openAbout() {
    openSheet({
      title: 'App Version',
      subtitle: 'Gallery v' + APP_VERSION,
      body: '<div class="info-list">' +
        '<div class="info-row"><span class="info-label">Version</span><span class="info-value">v' + APP_VERSION + '</span></div>' +
        '<div class="info-row"><span class="info-label">Platform</span><span class="info-value">Android</span></div>' +
        '<div class="info-row"><span class="info-label">Storage</span><span class="info-value">On-device only</span></div>' +
        '<div class="info-row"><span class="info-label">Library</span><span class="info-value">' + visibleLiveItems().length + ' items · ' + getAlbums().length + ' albums</span></div>' +
        (hasNativeMedia() ? '<div class="info-row"><span class="info-label">All files access</span><span class="info-value">' + (State.media.access === 'full' ? 'Allowed' : State.media.access === 'partial' ? 'Limited' : 'Not allowed') + ' · ' + State.media.count + ' device items</span></div>' : '') +
        '</div>',
      actions: '<button class="sheet-btn filled" type="button" data-action="close-sheet">Close</button>'
    });
  }

  function openHelp() {
    var faqs = [
      ['How do I show all photos and videos on my device?', 'Tap All files access on the Photos, Videos or Albums screen (or in the menu). Android asks for Photos and videos permission; allow it and every photo and video on your device appears automatically, grouped into albums. If you choose limited access, a banner lets you allow everything with one tap. Nothing is uploaded — your media stays on this device.'],
      ['How do I add media from one folder only?', 'Open Photos or Albums and tap Choose folder or Select files. On Android this opens the system picker so you can add just the folder or files you want. You can also tap the camera button to take a photo with your device’s camera.'],
      ['What happens when I delete a device photo?', 'Photos and videos shown through All files access stay in place on your device. Deleting one opens Android’s own confirmation dialog and removes it from device storage permanently. Items you added manually are kept in Trash first (see Trash).'],
      ['Why are some files missing?', 'Gallery shows image and video formats your device can decode. Formats such as HEIC, RAW, or unusual codecs may be skipped. Duplicate files are added only once.'],
      ['How does Trash work?', 'Deleted items you added are kept in Trash for the retention period set in Settings, then removed automatically. While Trash has at least one item, a Trash album card appears in Albums so you can restore items or delete them forever. The card disappears again when Trash is empty.'],
      ['How do I pin an album?', 'Press and hold an album in Albums, then choose Pin to top. Pinned albums stay ahead of the rest. Camera is always shown first and Screenshots second.'],
      ['Where are my hidden project folders?', 'Project and resource folders are grouped in the locked Hidden section below all albums. Tap Show hidden photos and videos to unlock them for this session, then press and hold any album to hide or show it. Hidden folders stay out of Photos, Videos, Favorites and search, and lock again when the app restarts.'],
      ['How do I set an album cover?', 'Open any photo in the album, open More options and choose Set as cover. The chosen photo becomes that album’s cover.'],
      ['How do I start a slideshow?', 'Open any photo and tap Slideshow. Change the interval, transition, and random play in Settings. Tap the screen to stop a slideshow.'],
      ['How do I use the viewer?', 'Swipe left or right to move between items, pinch or double-tap to zoom, and swipe down to close. Videos keep their last playback position when Remember the last playback progress is on. While watching a video, double-tap the left or right side of the screen to rewind or fast-forward.'],
      ['How do I find my favorites?', 'Tap the heart on any photo or video in the viewer or selection bar. Favorites appear as a dedicated card in Albums and in the Photos menu.'],
      ['How do I edit a photo?', 'Open a photo, open More options and choose Edit. Tap an adjustment button (Brightness, Contrast, Saturation or Warmth) to reveal its slider, drag to tune it live, pick a filter, then tap Save copy to keep the original and save the edited photo as a new item.'],
      ['How do I change the grid size?', 'In selection mode open the menu and choose Column count, or set it from Settings. You can pick between 1 and 10 columns.'],
      ['Where is my data stored?', 'Everything — media, previews, and settings — is stored locally in this app on this device. Gallery has no servers, no accounts, and no ads.']
    ];
    openSheet({
      title: 'Help & Tips',
      body: '<div class="help-list">' + faqs.map(function (f) {
        return '<div class="help-item"><p class="help-q">' + escHtml(f[0]) + '</p><p class="help-a">' + escHtml(f[1]) + '</p></div>';
      }).join('') + '</div>',
      actions: '<button class="sheet-btn filled" type="button" data-action="close-sheet">Close</button>'
    });
  }

  function openAdFree() {
    openSheet({
      title: '',
      body: '<div class="vip-hero">' +
          '<div class="vip-crown-wrap">' + Icons.crownVip() + '</div>' +
          '<h2 class="vip-title">Ad-Free Experience</h2>' +
          '<p class="vip-desc">Gallery is completely free and open source. There are no ads, no trackers, and no subscriptions — nothing to buy or unlock.</p>' +
        '</div>' +
        '<div class="vip-list">' +
          '<div class="vip-item">' + mi('check_circle') + '<span>No banner ads or pop-ups</span></div>' +
          '<div class="vip-item">' + mi('check_circle') + '<span>No tracking or personalized advertising</span></div>' +
          '<div class="vip-item">' + mi('check_circle') + '<span>All gallery features included forever</span></div>' +
        '</div>',
      actions: '<button class="sheet-btn filled" type="button" data-action="close-sheet">Close</button>'
    });
  }

  function formatInfoStamp(ts) {
    var d = new Date(ts || Date.now());
    function p(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function openDetails(item) {
    var v = State.viewer;
    if (!v || !item) return;
    if (v.info) { hideViewerInfo(); return; }
    var el = $('#viewer-info');
    if (!el) return;
    var rows = [
      ['Name', item.name],
      ['Size', Media.formatBytes(item.size || 0)]
    ];
    var path = item.relPath || (item.album && item.name ? '/' + item.album + '/' + item.name : '');
    if (path) rows.push(['Path', path]);
    if (item.width && item.height) {
      var mp = (item.width * item.height / 1000000).toFixed(1);
      rows.push(['Resolution', item.width + ' × ' + item.height + ' (' + mp + 'MP)']);
    }
    if (item.exifDate) rows.push(['Taken', formatInfoStamp(item.exifDate)]);
    if (item.gps && isFinite(item.gps.lat) && isFinite(item.gps.lon)) {
      rows.push(['Location', Number(item.gps.lat).toFixed(5) + ', ' + Number(item.gps.lon).toFixed(5)]);
    }
    if (item.orientation && item.orientation !== 1) {
      var oriText = { 2: 'Flipped', 3: '180°', 4: 'Flipped', 5: 'Flipped', 6: '90°', 7: 'Flipped', 8: '270°' }[item.orientation] || String(item.orientation);
      rows.push(['Orientation', oriText]);
    }
    if (item.kind === 'video' && item.duration) rows.push(['Duration', Media.formatDuration(item.duration)]);
    if (isDeviceItem(item)) rows.push(['Source', 'Device storage (MediaStore)']);
    rows.push(['Last Modified', formatInfoStamp(item.date)]);
    rows.push(['Date Added', formatInfoStamp(item.addedAt || item.date)]);
    var rot = v.rotations && v.rotations[item.id];
    if (rot) rows.push(['Rotation', rot + '°']);
    el.innerHTML = rows.map(function (r) {
      return '<div class="vi-row"><span class="vi-label">' + escHtml(r[0]) + ':</span> <span class="vi-value">' + escHtml(r[1]) + '</span></div>';
    }).join('');
    el.hidden = false;
    v.info = true;
    viewerEl.classList.add('info-open');
    var infoBtn = viewerEl.querySelector('#viewer-bottom [data-action="viewer-info"]');
    if (infoBtn) infoBtn.classList.add('is-active');
  }

  function hideViewerInfo() {
    var v = State.viewer;
    if (v) v.info = false;
    viewerEl.classList.remove('info-open');
    var el = $('#viewer-info');
    if (el) { el.hidden = true; el.innerHTML = ''; }
    var infoBtn = viewerEl.querySelector('#viewer-bottom [data-action="viewer-info"]');
    if (infoBtn) infoBtn.classList.remove('is-active');
  }

  function openColumnCountSheet() {
    openOptionSheet('columnCount', 'Column count', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(function (n) {
      return { value: String(n), label: n + (n === 1 ? ' column' : ' columns') };
    }));
  }

  function openSelectionMenu() {
    var s = State.selection;
    openPopup({
      title: 'Select',
      menuClass: 'menu-select',
      items: [
        { value: 'colcount', label: 'Column count' },
        { value: 'slideshow', label: 'Slide show' },
        { value: 'exclude-video', label: (s && s.excludeVideo ? '✓ ' : '') + 'Exclude video' },
        { value: 'trash', label: 'Trash' }
      ],
      onPick: async function (val) {
        if (val === 'colcount') return openColumnCountSheet();
        else if (val === 'slideshow') {
          var playIds = selectedItems().map(function (i) { return i.id; });
          if (!playIds.length) { toast('Select at least one item'); return; }
          exitSelection(true);
          openViewer(playIds, 0, 'media');
          startSlideshow();
        }
        else if (val === 'exclude-video') {
          if (s) {
            s.excludeVideo = !s.excludeVideo;
            if (s.excludeVideo) {
              Array.from(s.ids).forEach(function (id) {
                var it = State.byId.get(id);
                if (it && it.kind === 'video') s.ids.delete(id);
              });
            }
            toast(s.excludeVideo ? 'Videos will be excluded from the selection' : 'Videos included in the selection');
            renderAll(true);
          }
        }
        else if (val === 'trash') { State.selection = null; openTrash(); }
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Settings handlers                                                   */
  /* ------------------------------------------------------------------ */
  async function onSettingToggle(key) {
    var s = State.settings;
    if (key === 'trashEnabled' && s.trashEnabled) {
      confirmSheet({
        title: 'Turn off Trash?',
        message: 'Deleted items will be permanently removed instead of being kept in Trash.',
        confirmLabel: 'Turn off',
        danger: true,
        onConfirm: async function () {
          s.trashEnabled = false;
          await commitSettings();
          renderAll();
        }
      });
      return;
    }
    s[key] = !s[key];
    if (key === 'rememberProgress' && !s.rememberProgress) s.videoProgress = {};
    if (key === 'cachePreviews' && !s.cachePreviews) {
      /* stop generating new previews; existing cache remains until Clear cache */
    }
    await commitSettings();
    if (key === 'maxBrightness' && viewerEl) viewerEl.classList.toggle('max-brightness', !!s.maxBrightness);
    renderAll();
  }

  function openSetting(key) {
    var s = State.settings;
    switch (key) {
      case 'themeMode':
        return openOptionSheet('themeMode', 'Theme Mode', [
          { value: 'auto', label: 'Auto' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' }
        ]);
      case 'themeColor':
        return openColorSheet();
      case 'trashRetentionDays':
        return openOptionSheet('trashRetentionDays', 'Trash File Retention Period', [10, 30, 60].map(function (n) {
          return { value: String(n), label: n + ' days', desc: n === 60 ? 'Default' : '' };
        }));
      case 'excludeFolders':
        return openExcludeSheet();
      case 'videoLoop':
        return openOptionSheet('videoLoop', 'Video Loop', [
          { value: 'all', label: 'Loop All', desc: 'Play the next video when one finishes' },
          { value: 'one', label: 'Single Loop', desc: 'Repeat the current video' },
          { value: 'off', label: 'No Loop', desc: 'Stop at the end of the video' }
        ]);
      case 'fastForwardSeconds':
        return openOptionSheet('fastForwardSeconds', 'Change Fast Forward Time', [5, 10, 15, 30, 60].map(function (n) {
          return { value: String(n), label: n + ' seconds', desc: n === 10 ? 'Default' : '' };
        }));
      case 'defaultSort':
        return openSortSheet();
      case 'initialScreen':
        return openOptionSheet('initialScreen', 'Initial Screen', [
          { value: 'albums', label: 'Albums' },
          { value: 'photos', label: 'Photos' },
          { value: 'videos', label: 'Videos' },
          { value: 'settings', label: 'Settings' }
        ]);
      case 'slideshowInterval':
        return openOptionSheet('slideshowInterval', 'Slideshow Interval', [3, 5, 10, 14, 20, 30, 60].map(function (n) {
          return { value: String(n), label: n + ' sec', desc: n === 3 ? 'Default' : '' };
        }));
      case 'slideshowTransition':
        return openOptionSheet('slideshowTransition', 'Slideshow Transition', [
          { value: 'natural', label: 'Natural' },
          { value: 'fade', label: 'Fade' },
          { value: 'slide', label: 'Slide' },
          { value: 'zoom', label: 'Zoom' },
          { value: 'none', label: 'None' }
        ]);
      case 'clearCache':
        return openClearCache();
      case 'privacyPolicy':
        return openPrivacy();
      case 'help':
        return openHelp();
      case 'appVersion':
        return openAbout();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Navigation                                                          */
  /* ------------------------------------------------------------------ */
  function resetOverlaysForRoute() {
    if (State.search.active) State.search = { active: false, query: '' };
    State.selection = null;
  }

  function applyRouteChange() {
    if (State.route.name === 'album' && albumIsHidden(State.route.album) && !State.hiddenRevealed) {
      State.route = { name: 'tabs', tab: 'albums' };
      State.lastTabsTab = 'albums';
      history.replaceState({ route: State.route }, '');
    }
    resetOverlaysForRoute();
    renderAll(false);
    mainEl.scrollTop = 0;
  }

  function goTab(tab) {
    if (State.route.name === 'tabs' && State.route.tab === tab) {
      mainEl.scrollTop = 0;
      return;
    }
    State.lastTabsTab = tab;
    State.route = { name: 'tabs', tab: tab };
    if (history.state && history.state.route) history.replaceState({ route: State.route }, '');
    else history.pushState({ route: State.route }, '');
    applyRouteChange();
  }

  function openAlbum(name) {
    if (albumIsHidden(name) && !State.hiddenRevealed) {
      State.lastTabsTab = 'albums';
      State.route = { name: 'tabs', tab: 'albums' };
      history.replaceState({ route: State.route }, '');
      applyRouteChange();
      return;
    }
    var route = { name: 'album', album: name };
    State.route = route;
    history.pushState({ route: route }, '');
    applyRouteChange();
  }

  function openFavorites() {
    var route = { name: 'favorites' };
    State.route = route;
    history.pushState({ route: route }, '');
    applyRouteChange();
  }

  function openTrash() {
    var route = { name: 'trash' };
    State.route = route;
    history.pushState({ route: route }, '');
    applyRouteChange();
  }

  function goBackToTabs() {
    var tab = State.lastTabsTab || 'albums';
    State.route = { name: 'tabs', tab: tab };
    history.replaceState({ route: State.route }, '');
    applyRouteChange();
  }

  function goBackRoute() {
    if (history.state && history.state.route && history.state.route.name !== 'tabs') {
      history.back();
    } else {
      goBackToTabs();
    }
  }

  function pickFiles() {
    var input = $('#file-picker');
    input.value = '';
    input.click();
  }

  function openSearch() {
    State.selection = null;
    State.search = { active: true, query: '' };
    renderAll(true);
  }

  function closeSearch(silent) {
    if (!State.search.active) return;
    State.search = { active: false, query: '' };
    if (!silent) renderAll(true);
  }

  function clearSearchInput() {
    State.search.query = '';
    var inp = $('#search-input');
    if (inp) { inp.value = ''; inp.focus(); }
    var clr = $('.search-clear');
    if (clr) clr.hidden = true;
    renderMain(true);
  }

  /* ------------------------------------------------------------------ */
  /* Selection                                                           */
  /* ------------------------------------------------------------------ */
  function enterSelection(ids, context) {
    State.selection = { ids: new Set(ids || []), context: context || 'media', slideshow: false, excludeVideo: false };
    renderAll(true);
  }

  function exitSelection(silent) {
    if (!State.selection) return;
    State.selection = null;
    if (!silent) renderAll(true);
  }

  function allVisibleSelected() {
    var s = State.selection;
    if (!s) return false;
    var list = currentVisibleItems();
    if (!list.length || !s.ids.size) return false;
    return list.every(function (i) { return s.ids.has(i.id); });
  }

  function toggleSelect(id) {
    var s = State.selection;
    if (!s) return;
    if (s.ids.has(id)) s.ids.delete(id);
    else s.ids.add(id);
    renderAll(true);
  }

  function selectedItems() {
    var s = State.selection;
    if (!s) return [];
    var out = [];
    s.ids.forEach(function (id) { var it = State.byId.get(id); if (it && !(s.excludeVideo && it.kind === 'video')) out.push(it); });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Sharing                                                             */
  /* ------------------------------------------------------------------ */
  function bufferToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var binary = '';
    var step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function hasNativeShare() {
    return !!(window.AndroidGallery && typeof window.AndroidGallery.beginShare === 'function');
  }

  async function shareViaNative(items) {
    var bridge = window.AndroidGallery;
    bridge.beginShare();
    var names = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (isDeviceItem(item)) {
        if (typeof bridge.addMediaUri === 'function' && bridge.addMediaUri(item.kind, item.mediaId, item.mime || '')) {
          names.push(item.name || ('gallery-' + (i + 1) + (item.kind === 'video' ? '.mp4' : '.jpg')));
          continue;
        }
        continue;
      }
      var blob = item.blob;
      if (!blob) continue;
      var mime = item.mime || blob.type || 'application/octet-stream';
      var name = item.name || ('gallery-' + (i + 1) + (item.kind === 'video' ? '.mp4' : '.jpg'));
      if (!bridge.beginFile(name, mime)) throw new Error('beginFile failed');
      var chunkSize = 512 * 1024;
      for (var off = 0; off < blob.size; off += chunkSize) {
        var part = blob.slice(off, Math.min(blob.size, off + chunkSize));
        var buf = await part.arrayBuffer();
        if (!bridge.appendChunk(bufferToBase64(buf))) throw new Error('appendChunk failed');
      }
      if (!bridge.finishFile(mime)) throw new Error('finishFile failed');
      names.push(name);
    }
    if (!names.length) throw new Error('no files');
    bridge.launchShare(names.length === 1 ? names[0] : 'Gallery');
  }

  async function shareItems(items) {
    items = (items || []).filter(hasMediaSource);
    if (!items.length) { toast('Nothing to share'); return; }

    /* Real system share sheet inside the Android app */
    if (hasNativeShare()) {
      try {
        toast('Preparing to share…', null, null, 1600);
        await shareViaNative(items);
      } catch (err) {
        toast('Could not open the share sheet');
      }
      return;
    }

    var files = items.map(function (i) {
      if (!i.blob) return null;
      try { return new File([i.blob], i.name, { type: i.mime || i.blob.type || 'application/octet-stream' }); }
      catch (e) { return null; }
    }).filter(Boolean);
    if (!files.length) { toast('Nothing to share'); return; }
    try {
      if (navigator.share && navigator.canShare && navigator.canShare({ files: files })) {
        await navigator.share({ files: files, title: files.length === 1 ? files[0].name : 'Gallery' });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    var count = 0;
    files.slice(0, 3).forEach(function (f) {
      var a = document.createElement('a');
      var u = URL.createObjectURL(f);
      a.href = u; a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 30000);
      count++;
    });
    toast(files.length > count ? 'Sharing is not available here — first ' + count + ' files downloaded' : 'Download started');
  }

  /* ------------------------------------------------------------------ */
  /* Viewer                                                              */
  /* ------------------------------------------------------------------ */
  function currentViewerItem() {
    var v = State.viewer;
    return v ? State.byId.get(v.list[v.index]) : null;
  }

  function viewerUnavailable(message) {
    return '<div class="viewer-missing"><span class="mi">broken_image</span><p>' + escHtml(message) + '</p></div>';
  }

  /** Shows the image error. If the URL returned a bad HTTP status, adds it to the message. */
  function viewerImageFailed(token, url) {
    wrapEl.innerHTML = viewerUnavailable('Could not load this image.');
    if (!url || typeof fetch !== 'function') return;
    fetch(url, { cache: 'no-store' }).then(function (resp) {
      if (token !== viewerToken || !State.viewer) return;
      if (resp.status && resp.status !== 200) {
        if (resp.status === 415) wrapEl.innerHTML = viewerUnavailable('This image file is broken or not supported.');
        else wrapEl.innerHTML = viewerUnavailable('Could not load this image. (HTTP ' + resp.status + ')');
      }
    }).catch(function () {});
  }

  function openViewer(ids, index, context) {
    ids = (ids || []).filter(function (id) { return State.byId.has(id); });
    if (!ids.length) return;
    if (index < 0 || index >= ids.length) index = 0;
    State.selection = null;
    State.viewer = {
      list: ids,
      index: index,
      context: context || 'media',
      slideshow: { active: false, timer: null },
      zoom: { scale: 1, tx: 0, ty: 0 },
      rotations: {},
      info: false,
      showFilename: viewerShowFilename,
      currentVideo: null,
      videoSaveAt: 0
    };
    viewerEl.hidden = false;
    viewerEl.setAttribute('aria-hidden', 'false');
    viewerEl.classList.toggle('max-brightness', !!State.settings.maxBrightness);
    document.body.classList.add('viewer-open');
    viewerShow(index, { anim: 'none', initial: true });
  }

  function renderViewerTop() {
    var v = State.viewer;
    if (!v) return;
    var item = currentViewerItem();
    if (!item) return;
    var counter = $('#viewer-counter');
    if (counter) counter.textContent = ((v.index + 1) + '/' + v.list.length);
    var rotBtn = viewerEl.querySelector('[data-action="viewer-rotate"]');
    if (rotBtn) rotBtn.hidden = item.kind !== 'image';
    viewerEl.classList.toggle('single-item', v.list.length < 2);
  }

  function renderViewerBottom() {
    var v = State.viewer;
    if (!v) return;
    var trashMode = v.context === 'trash';
    var item = currentViewerItem();
    function act(action, icon, label, cls) {
      return '<button class="viewer-action' + (cls ? ' ' + cls : '') + '" type="button" data-action="' + action + '" aria-label="' + label + '"><span class="mi">' + icon + '</span></button>';
    }
    var html;
    if (trashMode) {
      html = act('viewer-restore', 'restore_from_trash', 'Restore') +
        act('viewer-delete-forever', 'delete_forever', 'Delete') +
        act('viewer-info', 'info', 'Info') +
        act('viewer-menu', 'more_vert', 'More options');
    } else {
      html = act('viewer-favorite', 'favorite', 'Favorite', item && item.favorite ? 'is-active is-fav' : '') +
        act('viewer-share', 'share', 'Share') +
        act('viewer-delete', 'delete', 'Delete') +
        act('viewer-info', 'info', 'Info') +
        act('viewer-menu', 'more_vert', 'More options');
    }
    var bottom = $('#viewer-bottom');
    if (bottom) bottom.innerHTML = html;
    var infoBtn = bottom && bottom.querySelector('[data-action="viewer-info"]');
    if (infoBtn) infoBtn.classList.toggle('is-active', !!v.info);
  }

  function cleanupViewerMedia() {
    var v = State.viewer;
    if (v && v.currentVideo) {
      try {
        if (State.settings.rememberProgress) {
          State.settings.videoProgress = State.settings.videoProgress || {};
          var id = v.currentVideo.dataset.itemId;
          if (id) State.settings.videoProgress[id] = v.currentVideo.currentTime || 0;
          persistSettings();
        }
        v.currentVideo.pause();
      } catch (e) {}
      v.currentVideo = null;
    }
  }

  function viewerShow(index, opts) {
    opts = opts || {};
    var v = State.viewer;
    if (!v) return;
    var len = v.list.length;
    if (!len) { closeViewer(); return; }
    index = ((index % len) + len) % len;
    v.index = index;
    if (v.slideshow.timer) { clearTimeout(v.slideshow.timer); v.slideshow.timer = null; }
    cleanupViewerMedia();
    resetZoom(true);
    hideViewerInfo();
    var item = currentViewerItem();
    if (!item) { closeViewer(); return; }
    updateViewerFilename();
    viewerEl.classList.remove('chrome-hidden');
    wrapEl.style.transition = 'none';
    wrapEl.style.transform = '';
    wrapEl.style.opacity = '';
    var anim = opts.anim || 'none';
    var animClass = anim === 'slide' && opts.dir === -1 ? 'anim-slide-back' : 'anim-' + anim;
    wrapEl.className = 'viewer-media-wrap ' + animClass;
    void wrapEl.offsetWidth;
    wrapEl.innerHTML = '';
    var loading = $('#viewer-loading');
    if (loading) loading.hidden = true;
    renderViewerTop();
    renderViewerBottom();
    if (v.slideshow.active) {
      viewerEl.classList.add('slideshow-active');
      var note = $('#viewer-slideshow-note');
      if (note) note.hidden = false;
    } else {
      viewerEl.classList.remove('slideshow-active');
      var note2 = $('#viewer-slideshow-note');
      if (note2) note2.hidden = true;
    }
    mountViewerItem(item, ++viewerToken);
    if (v.slideshow.active) scheduleSlideshow();
  }

  async function mountViewerItem(item, token) {
    var v = State.viewer;
    if (!v) return;
    if (!hasMediaSource(item)) {
      wrapEl.innerHTML = viewerUnavailable('This item is no longer available on this device.');
      return;
    }
    var url = null;
    var fallbackUrl = null;
    var loading = $('#viewer-loading');
    if (isDeviceItem(item)) {
      url = deviceSrc(item, 'full');
      if (item.kind === 'image') fallbackUrl = deviceFallbackSrc(item, 'full');
    } else if (item.kind === 'image' && Media.needsNative(item.name, item.mime)) {
      if (loading) loading.hidden = false;
      url = await ensureNativeDecoded(item);
      if (token !== viewerToken || !State.viewer) return;
      if (!url) {
        if (loading) loading.hidden = true;
        wrapEl.innerHTML = viewerUnavailable('Could not load this image.');
        return;
      }
    } else if (item.kind === 'video' && Media.needsNativeVideo(item.name, item.mime)) {
      if (loading) loading.hidden = false;
      url = await ensureNativeDecoded(item);
      if (token !== viewerToken || !State.viewer) return;
      if (!url) {
        if (loading) loading.hidden = true;
        wrapEl.innerHTML = viewerUnavailable('Could not play this video. The format may not be supported on this device.');
        renderViewerBottom();
        return;
      }
    } else {
      url = urlFor('f:' + item.id, item.blob);
    }
    if (token !== viewerToken || !State.viewer) return;

    if (item.kind === 'image') {
      var img = new Image();
      var triedFallback = false;
      img.className = 'viewer-img';
      img.alt = item.name || '';
      img.draggable = false;
      if (loading) loading.hidden = false;
      img.onload = function () { if (token === viewerToken && loading) loading.hidden = true; };
      img.onerror = function () {
        if (token !== viewerToken) return;
        if (fallbackUrl && !triedFallback) {
          triedFallback = true;
          if (loading) loading.hidden = false;
          img.src = fallbackUrl;
          return;
        }
        if (loading) loading.hidden = true;
        viewerImageFailed(token, img.src);
      };
      img.src = url;
      wrapEl.appendChild(img);
      applyZoomTransform(true);
      if (img.complete) { if (loading) loading.hidden = true; }
      return;
    }

    var vid = document.createElement('video');
    vid.className = 'viewer-video';
    vid.controls = true;
    vid.playsInline = true;
    vid.setAttribute('playsinline', '');
    vid.preload = 'auto';
    vid.dataset.itemId = item.id;
    var loopMode = State.settings.videoLoop || 'all';
    vid.loop = loopMode === 'one' && !State.viewer.slideshow.active;
    vid.addEventListener('loadedmetadata', function () {
      if (State.settings.rememberProgress) {
        var p = State.settings.videoProgress ? State.settings.videoProgress[item.id] : 0;
        if (p > 1 && (!vid.duration || p < vid.duration - 3)) {
          try { vid.currentTime = p; } catch (e) {}
        }
      }
    }, { once: true });
    vid.addEventListener('timeupdate', function () {
      if (!State.settings.rememberProgress || !State.viewer) return;
      var t = Date.now();
      if (t - State.viewer.videoSaveAt > 2000) {
        State.viewer.videoSaveAt = t;
        State.settings.videoProgress = State.settings.videoProgress || {};
        State.settings.videoProgress[item.id] = vid.currentTime || 0;
        persistSettings();
      }
    });
    vid.addEventListener('ended', function () { onVideoEnded(item, vid); });
    vid.addEventListener('error', function () {
      if (token !== viewerToken) return;
      wrapEl.innerHTML = viewerUnavailable('Could not play this video. The format may not be supported on this device.');
      renderViewerBottom();
    });
    vid.src = url;
    wrapEl.classList.add('is-video');
    wrapEl.appendChild(vid);
    State.viewer.currentVideo = vid;
    var pr = vid.play();
    if (pr && pr.catch) pr.catch(function () { scheduleVideoFallback(vid); });
  }

  function nextViewerVideoIndex(v, from) {
    for (var step = 1; step < v.list.length; step++) {
      var i = (from + step) % v.list.length;
      var it = State.byId.get(v.list[i]);
      if (it && it.kind === 'video') return i;
    }
    return -1;
  }

  function onVideoEnded(item, vid) {
    var v = State.viewer;
    if (!v) return;
    if (State.settings.rememberProgress) {
      if (State.settings.videoProgress) delete State.settings.videoProgress[item.id];
      persistSettings();
    }
    if (v.slideshow.active) { slideshowAdvance(); return; }
    if ((State.settings.videoLoop || 'all') === 'all') {
      var next = nextViewerVideoIndex(v, v.index);
      if (next !== -1) { viewerShow(next, { anim: 'fade' }); return; }
      try { vid.currentTime = 0; var pr = vid.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
    }
  }

  function viewerStep(delta, opts) {
    var v = State.viewer;
    if (!v || v.list.length < 2) return;
    opts = opts || {};
    viewerShow(v.index + delta, { anim: opts.anim || 'slide', dir: delta < 0 ? -1 : 1 });
  }

  function closeViewer() {
    var v = State.viewer;
    if (!v) return;
    stopSlideshow(true);
    cleanupViewerMedia();
    viewerToken++;
    State.viewer = null;
    viewerEl.hidden = true;
    viewerEl.setAttribute('aria-hidden', 'true');
    viewerEl.className = 'viewer';
    wrapEl.innerHTML = '';
    wrapEl.className = 'viewer-media-wrap';
    var infoEl = $('#viewer-info'); if (infoEl) { infoEl.hidden = true; infoEl.innerHTML = ''; }
    var loading = $('#viewer-loading'); if (loading) loading.hidden = true;
    document.body.classList.remove('viewer-open');
    resetGesture();
    renderAll(true);
  }

  function toggleViewerChrome() {
    if (!State.viewer) return;
    viewerEl.classList.toggle('chrome-hidden');
  }

  /* --------------------------- Slideshow ---------------------------- */
  function scheduleSlideshow() {
    var v = State.viewer;
    if (!v || !v.slideshow.active) return;
    if (v.slideshow.timer) { clearTimeout(v.slideshow.timer); v.slideshow.timer = null; }
    var item = currentViewerItem();
    if (!item) return;
    if (item.kind === 'video') return; /* advance on ended */
    var secs = Math.max(1, Number(State.settings.slideshowInterval) || 3);
    v.slideshow.timer = setTimeout(function () {
      v.slideshow.timer = null;
      if (State.viewer && State.viewer.slideshow.active) slideshowAdvance();
    }, secs * 1000);
  }

  function scheduleVideoFallback(vid) {
    var v = State.viewer;
    if (!v || !v.slideshow.active) return;
    if (v.slideshow.timer) { clearTimeout(v.slideshow.timer); v.slideshow.timer = null; }
    var ms = 5000;
    try { if (vid && isFinite(vid.duration) && vid.duration > 0) ms = vid.duration * 1000 + 800; } catch (e) {}
    v.slideshow.timer = setTimeout(function () {
      v.slideshow.timer = null;
      if (State.viewer && State.viewer.slideshow.active) slideshowAdvance();
    }, ms);
  }

  function startSlideshow() {
    var v = State.viewer;
    if (!v) return;
    v.slideshow.active = true;
    viewerEl.classList.add('slideshow-active');
    viewerEl.classList.remove('chrome-hidden');
    var note = $('#viewer-slideshow-note'); if (note) note.hidden = false;
    var item = currentViewerItem();
    if (item && item.kind === 'video') {
      var vid = wrapEl.querySelector('.viewer-video');
      if (vid) { vid.loop = false; vid.currentTime = 0; var pr = vid.play(); if (pr && pr.catch) pr.catch(function () { scheduleVideoFallback(vid); }); }
    }
    renderViewerBottom();
    scheduleSlideshow();
  }

  function stopSlideshow(silent) {
    var v = State.viewer;
    if (!v) return;
    v.slideshow.active = false;
    if (v.slideshow.timer) { clearTimeout(v.slideshow.timer); v.slideshow.timer = null; }
    viewerEl.classList.remove('slideshow-active');
    var note = $('#viewer-slideshow-note'); if (note) note.hidden = true;
    if (silent) return;
    var item = currentViewerItem();
    if (item && item.kind === 'video') {
      var vid = wrapEl.querySelector('.viewer-video');
      if (vid) vid.loop = (State.settings.videoLoop === 'one');
    }
    renderViewerBottom();
  }

  function toggleSlideshow() {
    var v = State.viewer;
    if (!v) return;
    if (v.slideshow.active) stopSlideshow();
    else startSlideshow();
  }

  function slideshowAdvance() {
    var v = State.viewer;
    if (!v) return;
    var len = v.list.length;
    if (len < 2) { scheduleSlideshow(); return; }
    var next;
    if (State.settings.slideshowRandom) {
      do { next = Math.floor(Math.random() * len); } while (next === v.index && len > 1);
    } else {
      next = (v.index + 1) % len;
    }
    var t = State.settings.slideshowTransition || 'natural';
    if (t === 'natural') t = 'fade';
    viewerShow(next, { anim: t === 'none' ? 'none' : t });
  }

  /* ----------------------------- Zoom ------------------------------- */
  function zoomBounds(scale) {
    var img = wrapEl.querySelector('.viewer-img');
    var item = currentViewerItem();
    var rot = (item && State.viewer && State.viewer.rotations[item.id]) || 0;
    var w = img ? img.clientWidth : (stageEl.clientWidth || 360);
    var h = img ? img.clientHeight : (stageEl.clientHeight || 640);
    if (rot % 180 !== 0) { var tmp = w; w = h; h = tmp; }
    return { x: Math.max(0, w * (scale - 1) / 2), y: Math.max(0, h * (scale - 1) / 2) };
  }

  function applyZoomTransform(instant) {
    var v = State.viewer;
    if (!v) return;
    var img = wrapEl.querySelector('.viewer-img');
    if (!img) return;
    var item = currentViewerItem();
    var rot = (item && v.rotations[item.id]) || 0;
    var swap = rot % 180 !== 0;
    var sw = stageEl.clientWidth, sh = stageEl.clientHeight;
    img.style.maxWidth = (swap && sh > 0) ? sh + 'px' : '100%';
    img.style.maxHeight = (swap && sw > 0) ? sw + 'px' : '100%';
    img.style.transition = instant ? 'none' : 'transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)';
    img.style.transform = 'translate3d(' + v.zoom.tx + 'px, ' + v.zoom.ty + 'px, 0) scale(' + v.zoom.scale + ') rotate(' + rot + 'deg)';
    img.classList.toggle('is-zoomed', v.zoom.scale > 1.02);
    if (instant) void img.offsetWidth;
  }

  function setZoom(scale, tx, ty, instant) {
    var v = State.viewer;
    if (!v) return;
    scale = Math.min(6, Math.max(1, scale));
    if (scale <= 1.02) { scale = 1; tx = 0; ty = 0; }
    var b = zoomBounds(scale);
    tx = Math.max(-b.x, Math.min(b.x, tx));
    ty = Math.max(-b.y, Math.min(b.y, ty));
    v.zoom = { scale: scale, tx: tx, ty: ty };
    applyZoomTransform(instant);
  }

  function resetZoom(instant) {
    var v = State.viewer;
    if (!v) return;
    v.zoom = { scale: 1, tx: 0, ty: 0 };
    applyZoomTransform(instant);
  }

  function toggleZoomAt(x, y) {
    var v = State.viewer;
    if (!v) return;
    var img = wrapEl.querySelector('.viewer-img');
    if (!img) return;
    if (v.zoom.scale > 1.05) { setZoom(1, 0, 0, false); return; }
    var rect = stageEl.getBoundingClientRect();
    var px = x - rect.left - rect.width / 2;
    var py = y - rect.top - rect.height / 2;
    var scale = 2.6;
    setZoom(scale, px * (1 - scale), py * (1 - scale), false);
  }

  /* -------------------------- Viewer actions ------------------------ */
  function viewerRotate() {
    var v = State.viewer;
    var item = currentViewerItem();
    if (!v || !item || item.kind !== 'image') return;
    v.rotations[item.id] = (((v.rotations[item.id] || 0) + 90) % 360);
    resetZoom(true);
  }

  async function viewerToggleFavorite() {
    var v = State.viewer;
    var item = currentViewerItem();
    if (!v || !item) return;
    var nextFav = !item.favorite;
    await setItemsFavorite([item], nextFav);
    renderViewerTop();
    renderViewerBottom();
    renderAll(true);
    toast(item.favorite ? 'Added to favorites' : 'Removed from favorites');
  }

  function removeCurrentFromViewer() {
    var v = State.viewer;
    if (!v) return;
    var currentId = v.list[v.index];
    v.list = v.list.filter(function (id) { return id !== currentId; });
    if (!v.list.length) { closeViewer(); return; }
    if (v.index >= v.list.length) v.index = 0;
    viewerShow(v.index, { anim: 'fade' });
    if (State.selection) {
      State.selection.ids.delete(currentId);
    }
  }

  async function viewerDelete() {
    var v = State.viewer;
    var item = currentViewerItem();
    if (!v || !item) return;
    if (isDeviceItem(item)) {
      /* Device files are removed for real through the system delete dialog. */
      nativeMediaDelete([item.id]);
      return;
    }
    if (State.settings.trashEnabled) {
      item.trashedAt = Date.now();
      await Store.putItems([item]);
      removeCurrentFromViewer();
      toast('Moved to Trash');
    } else {
      confirmSheet({
        title: 'Delete permanently?',
        message: '“' + item.name + '” will be permanently deleted. This cannot be undone.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async function () {
          await permanentlyDelete([item.id]);
          removeCurrentFromViewer();
          toast('Deleted');
        }
      });
    }
  }

  async function viewerRestore() {
    var item = currentViewerItem();
    if (!item) return;
    item.trashedAt = null;
    await Store.putItems([item]);
    removeCurrentFromViewer();
    toast('Restored to ' + item.album);
  }

  function viewerDeleteForever() {
    var item = currentViewerItem();
    if (!item) return;
    confirmSheet({
      title: 'Delete permanently?',
      message: '“' + item.name + '” will be permanently deleted. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async function () {
        await permanentlyDelete([item.id]);
        removeCurrentFromViewer();
        toast('Deleted permanently');
      }
    });
  }

  async function viewerMenu() {
    var v = State.viewer;
    var item = currentViewerItem();
    if (!v || !item) return;
    var deviceItem = isDeviceItem(item);
    var menuItems = [];
    /* Rename / move / copy change the app's own library records, so they are only offered for added items. */
    if (!deviceItem) {
      menuItems.push({ value: 'copy-to', label: 'Copy to' });
      menuItems.push({ value: 'move-to', label: 'Move to' });
    }
    menuItems.push({ value: 'edit', label: 'Edit' });
    if (!deviceItem) menuItems.push({ value: 'rename', label: 'Rename' });
    menuItems.push({ value: 'set-as-cover', label: 'Set as cover' });
    menuItems.push({ value: 'filename', label: v.showFilename ? 'Hide filename' : 'Show filename' });
    openPopup({
      dim: true,
      menuClass: 'menu-viewer',
      items: menuItems,
      onPick: async function (val) {
        if (val === 'copy-to' || val === 'move-to') return openAlbumTargetSheet(val === 'copy-to');
        else if (val === 'edit') return openQuickEditor(item);
        else if (val === 'rename') return openRenameSheet(item);
        else if (val === 'set-as-cover') return setAsCover(item);
        else if (val === 'filename') return toggleViewerFilename();
      }
    });
  }

  async function toggleViewerFilename() {
    var v = State.viewer;
    if (!v) return;
    v.showFilename = !v.showFilename;
    viewerShowFilename = v.showFilename;
    updateViewerFilename();
    toast(v.showFilename ? 'Filename shown' : 'Filename hidden');
  }

  function updateViewerFilename() {
    var v = State.viewer;
    var el = $('#viewer-filename');
    if (!el) return;
    var item = currentViewerItem();
    var show = !!(v && v.showFilename && item);
    el.hidden = !show;
    el.textContent = show ? (item.name || '') : '';
  }

  function uniqueAlbumName(album, name) {
    var taken = new Set(liveItems().filter(function (i) { return i.album === album; }).map(function (i) { return i.name; }));
    if (!taken.has(name)) return name;
    var dot = name.lastIndexOf('.');
    var base = dot > 0 ? name.slice(0, dot) : name;
    var ext = dot > 0 ? name.slice(dot) : '';
    for (var n = 1; n < 10000; n++) {
      var candidate = base + ' (' + n + ')' + ext;
      if (!taken.has(candidate)) return candidate;
    }
    return base + ' (' + Date.now() + ')' + ext;
  }

  function openAlbumTargetSheet(isCopy) {
    var albums = getAlbums();
    if (!albums.length) { toast('No albums yet'); return; }
    var body = albums.map(function (a) {
      return '<button class="opt-btn" type="button" data-action="album-target" data-album="' + esc(a.name) + '" data-copy="' + (isCopy ? '1' : '0') + '">' +
        '<span class="opt-label">' + escHtml(a.name) + '</span></button>';
    }).join('');
    openSheet({ title: isCopy ? 'Copy to' : 'Move to', body: body });
    State.sheet.onPick = async function (val) {
      var item = currentViewerItem();
      if (!item) return;
      if (isCopy) {
        var name = uniqueAlbumName(val, item.name || 'file');
        var copy = {
          id: Media.hash([item.id, val, name, Date.now(), Math.random()].join('|')),
          name: name, kind: item.kind, mime: item.mime, size: item.size,
          date: item.date, addedAt: Date.now(), album: val,
          width: item.width, height: item.height, duration: item.duration,
          favorite: false, source: item.source || 'copy', blob: item.blob
        };
        await Store.putItem(copy);
        State.items.push(copy);
        rebuildIndex();
        closeSheet();
        renderAll(true);
        toast('Copied to “' + val + '”');
      } else {
        if (item.album === val) { closeSheet(); return; }
        item.album = val;
        await Store.putItems([item]);
        closeSheet();
        renderAll(true);
        toast('Moved to “' + val + '”');
      }
    };
  }

  var EDITOR_FILTERS = [
    { id: 'original', label: 'Original', css: 'none' },
    { id: 'auto_fix', label: 'Auto Fix', css: 'contrast(1.1) brightness(1.06) saturate(1.15)' },
    { id: 'sepia', label: 'Sepia', css: 'sepia(0.8)' },
    { id: 'gray_scale', label: 'Gray Scale', css: 'grayscale(1)' },
    { id: 'negative', label: 'Negative', css: 'invert(1)' },
    { id: 'documentary', label: 'Documentary', css: 'contrast(1.15) saturate(0.75)' },
    { id: 'lomish', label: 'Lomish', css: 'contrast(1.2) saturate(1.35) sepia(0.15)' },
    { id: 'vignette', label: 'Vignette', css: 'contrast(1.08) brightness(0.95)', vignette: true }
  ];
  var EDITOR_ADJUST = [
    { key: 'brightness', label: 'Brightness', min: 50, max: 150, step: 1, def: 100, unit: '%' },
    { key: 'contrast', label: 'Contrast', min: 50, max: 150, step: 1, def: 100, unit: '%' },
    { key: 'saturation', label: 'Saturation', min: 0, max: 200, step: 1, def: 100, unit: '%' },
    { key: 'warmth', label: 'Warmth', min: -50, max: 50, step: 1, def: 0, unit: '' }
  ];

  function editorDefaultAdjust() {
    var out = {};
    EDITOR_ADJUST.forEach(function (a) { out[a.key] = a.def; });
    return out;
  }

  function editorAdjustText(a, v) {
    if (a.unit === '%') return v + '%';
    return v > 0 ? '+' + v : String(v);
  }

  function editorPreset(ed) {
    return EDITOR_FILTERS.filter(function (x) { return x.id === ed.preset; })[0] || EDITOR_FILTERS[0];
  }

  function editorFilterCss(ed) {
    var parts = [];
    var preset = editorPreset(ed);
    if (preset.css && preset.css !== 'none') parts.push(preset.css);
    var a = ed.adjust || editorDefaultAdjust();
    if (Number(a.brightness) !== 100) parts.push('brightness(' + (Number(a.brightness) / 100).toFixed(3) + ')');
    if (Number(a.contrast) !== 100) parts.push('contrast(' + (Number(a.contrast) / 100).toFixed(3) + ')');
    if (Number(a.saturation) !== 100) parts.push('saturate(' + (Number(a.saturation) / 100).toFixed(3) + ')');
    return parts.length ? parts.join(' ') : 'none';
  }

  function editorTint(ed) {
    var w = Number(ed.adjust && ed.adjust.warmth) || 0;
    if (!w) return null;
    if (w > 0) return { color: 'rgb(255, 146, 56)', opacity: Math.min(0.85, (w / 50) * 0.8) };
    return { color: 'rgb(64, 140, 255)', opacity: Math.min(0.85, (Math.abs(w) / 50) * 0.8) };
  }

  var EDITOR_ADJUST_ICONS = {
    brightness: 'brightness_high',
    contrast: 'filter',
    saturation: 'auto_awesome',
    warmth: 'tune'
  };
  var EDITOR_ADJUST_COLORS = {
    brightness: '#f6c343',
    contrast: '#9aa7ff',
    saturation: '#ff7ab8',
    warmth: '#ff9640'
  };
  var EDITOR_ADJUST_HINTS = {
    brightness: 'Darker  ←→  Brighter',
    contrast: 'Softer  ←→  Stronger',
    saturation: 'Muted  ←→  Vivid',
    warmth: 'Cooler  ←→  Warmer'
  };

  function editorSliderRow(a, value) {
    var v = value == null ? a.def : Number(value);
    var pct = ((v - a.min) / (a.max - a.min)) * 100;
    return '<label class="ed-slider-row" data-row="' + a.key + '">' +
      '<span class="ed-slider-label">' + escHtml(a.label) + '</span>' +
      '<input class="ed-slider" type="range" min="' + a.min + '" max="' + a.max + '" step="' + a.step + '" value="' + v + '" data-adjust="' + a.key + '" style="--p:' + pct + '%" aria-label="' + escHtml(a.label) + '">' +
      '<span class="ed-slider-val" data-val="' + a.key + '">' + escHtml(editorAdjustText(a, v)) + '</span>' +
    '</label>';
  }

  function editorAdjustButton(a, value) {
    var v = value == null ? a.def : Number(value);
    var changed = v !== a.def;
    return '<button class="ed-adjust-btn' + (changed ? ' changed' : '') + '" type="button" data-action="ed-adjust-toggle" data-adjust-key="' + a.key + '" aria-expanded="false" style="--ad-col:' + EDITOR_ADJUST_COLORS[a.key] + '">' +
      '<span class="mi ed-adjust-ico">' + EDITOR_ADJUST_ICONS[a.key] + '</span>' +
      '<span class="ed-adjust-name">' + escHtml(a.label) + '</span>' +
      '<span class="ed-adjust-val" data-val="' + a.key + '">' + escHtml(editorAdjustText(a, v)) + '</span>' +
    '</button>';
  }

  function editorAdjustByKey(key) {
    return EDITOR_ADJUST.filter(function (x) { return x.key === key; })[0] || null;
  }

  function updateEditorAdjustButtons(ed) {
    if (!ed) return;
    $$('.ed-adjust-btn', sheetRoot).forEach(function (btn) {
      var key = btn.dataset.adjustKey;
      var a = editorAdjustByKey(key);
      if (!a) return;
      var v = Number(ed.adjust[key]);
      if (!isFinite(v)) v = a.def;
      var open = ed.adjustOpen === key;
      btn.classList.toggle('active', open);
      btn.classList.toggle('changed', v !== a.def);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      var badge = btn.querySelector('.ed-adjust-val');
      if (badge) badge.textContent = editorAdjustText(a, v);
    });
  }

  /** One slider at a time: tap a button to reveal its slider, tap again to collapse, tap another to swap. */
  function setEditorAdjustOpen(key) {
    var ed = State.editor;
    if (!ed) return;
    var panel = $('#ed-adjust-panel', sheetRoot);
    var inner = $('#ed-adjust-inner', sheetRoot);
    if (!panel || !inner) return;
    var a = editorAdjustByKey(key);
    if (!a || ed.adjustOpen === key) {
      ed.adjustOpen = null;
      panel.classList.remove('open');
      panel.setAttribute('aria-hidden', 'true');
      panel.dataset.key = '';
      updateEditorAdjustButtons(ed);
      return;
    }
    var switching = !!ed.adjustOpen && ed.adjustOpen !== key;
    ed.adjustOpen = key;
    inner.innerHTML = editorSliderRow(a, ed.adjust[key]) + '<div class="ed-adjust-hint" data-hint="' + key + '">' + escHtml(EDITOR_ADJUST_HINTS[key] || '') + '</div>';
    var input = inner.querySelector('.ed-slider');
    if (input) updateEditorControl(input);
    panel.dataset.key = key;
    panel.setAttribute('aria-hidden', 'false');
    panel.classList.remove('open');
    void panel.offsetWidth;
    panel.classList.add('open');
    if (switching) {
      var row = inner.querySelector('.ed-slider-row');
      if (row) {
        row.classList.remove('swap-in');
        void row.offsetWidth;
        row.classList.add('swap-in');
      }
    }
    updateEditorAdjustButtons(ed);
  }

  async function openQuickEditor(item) {
    if (!item || item.kind !== 'image' || !hasMediaSource(item)) { toast('Editing is only available for photos'); return; }
    if (!isDeviceItem(item) && Media.needsNative(item.name, item.mime)) {
      await ensureNativeDecoded(item);
    }
    var ed = { item: item, rot: 0, flipH: false, flipV: false, preset: 'original', adjust: editorDefaultAdjust(), adjustOpen: null, saving: false };
    State.editor = ed;
    var fullSrc = editorFullUrl(item);
    var src = fullSrc;
    if (!isDeviceItem(item)) {
      var thumb = await Store.getThumb(item.id).catch(function () { return null; });
      if (thumb && thumb.blob) src = urlFor('t:' + item.id, thumb.blob);
    }
    var chips = EDITOR_FILTERS.map(function (f) {
      return '<button class="ed-chip' + (f.id === 'original' ? ' selected' : '') + '" type="button" data-action="ed-filter" data-filter="' + f.id + '">' + escHtml(f.label) + '</button>';
    }).join('');
    var adjustButtons = EDITOR_ADJUST.map(function (a) { return editorAdjustButton(a, ed.adjust[a.key]); }).join('');
    openSheet({
      title: 'Edit',
      body: '<div class="ed-body">' +
          '<div class="ed-wrap"><div class="ed-canvas-wrap" id="ed-canvas-wrap">' +
            '<img id="ed-preview" class="ed-preview" src="' + esc(src) + '" alt="">' +
            '<div id="ed-tint" class="ed-tint"></div>' +
            '<div id="ed-vignette" class="ed-vignette"></div>' +
          '</div></div>' +
          '<div class="ed-row">' +
            '<button class="ed-btn" type="button" data-action="ed-rotate-left"><span class="mi flip-x">rotate_right</span><span>Rotate left</span></button>' +
            '<button class="ed-btn" type="button" data-action="ed-rotate-right">' + mi('rotate_right') + '<span>Rotate right</span></button>' +
            '<button class="ed-btn" type="button" data-action="ed-flip-h">' + Icons.flipGlyph(false) + '<span>Flip H</span></button>' +
            '<button class="ed-btn" type="button" data-action="ed-flip-v">' + Icons.flipGlyph(true) + '<span>Flip V</span></button>' +
          '</div>' +
          '<div class="ed-section-head"><span>Adjust</span><button class="ed-reset" type="button" data-action="ed-reset">Reset</button></div>' +
          '<div class="ed-adjust" id="ed-adjust">' +
            '<div class="ed-adjust-tabs" role="tablist" aria-label="Adjustments">' + adjustButtons + '</div>' +
            '<div class="ed-adjust-panel" id="ed-adjust-panel" aria-hidden="true">' +
              '<div class="ed-adjust-inner" id="ed-adjust-inner"></div>' +
            '</div>' +
          '</div>' +
          '<div class="ed-section-head"><span>Filters</span></div>' +
          '<div class="ed-filters">' + chips + '</div>' +
        '</div>',
      actions: '<button class="sheet-btn ghost" type="button" data-action="close-sheet">Cancel</button>' +
        '<button class="sheet-btn filled" type="button" data-action="ed-save">Save copy</button>'
    });
    var panel = $('.sheet-panel', sheetRoot);
    if (panel) panel.classList.add('editor-sheet');
    State.sheet.onClose = function () { State.editor = null; };
    var preview = $('#ed-preview');
    if (preview) {
      preview.addEventListener('load', function () {
        if (State.editor === ed) updateEditorPreview();
      });
      preview.addEventListener('error', function () {
        if (preview.dataset.fallback === '1' || preview.src === fullSrc) {
          var holder = preview.closest('.ed-wrap');
          if (holder) holder.innerHTML = '<div class="ed-error">Could not preview this image</div>';
          return;
        }
        preview.dataset.fallback = '1';
        preview.src = fullSrc;
      });
      if (preview.complete && preview.naturalWidth) updateEditorPreview();
    }
  }

  function updateEditorControl(input) {
    if (!input) return;
    var key = input.dataset.adjust;
    var a = EDITOR_ADJUST.filter(function (x) { return x.key === key; })[0];
    if (!a) return;
    var val = Number(input.value);
    if (!isFinite(val)) val = a.def;
    var pct = ((val - a.min) / (a.max - a.min)) * 100;
    input.style.setProperty('--p', pct + '%');
    var row = input.closest('.ed-slider-row');
    var label = row && row.querySelector('.ed-slider-val');
    if (label) label.textContent = editorAdjustText(a, val);
    if (State.editor) updateEditorAdjustButtons(State.editor);
  }

  function updateEditorPreview() {
    var ed = State.editor;
    if (!ed) return;
    var img = $('#ed-preview');
    if (!img) return;
    var canvasWrap = $('#ed-canvas-wrap');
    var outer = img.closest('.ed-wrap');
    var iw = img.naturalWidth, ih = img.naturalHeight;
    if (canvasWrap && outer && iw && ih) {
      var swap = ed.rot % 180 !== 0;
      var aw = Math.max(40, (outer.clientWidth || 320) - 20);
      var ah = Math.max(40, (outer.clientHeight || 240) - 16);
      var rw = swap ? ih : iw;
      var rh = swap ? iw : ih;
      var fit = Math.min(aw / rw, ah / rh);
      canvasWrap.style.width = Math.max(1, Math.round(iw * fit)) + 'px';
      canvasWrap.style.height = Math.max(1, Math.round(ih * fit)) + 'px';
      canvasWrap.style.transform = 'rotate(' + ed.rot + 'deg) scale(' + (ed.flipH ? -1 : 1) + ',' + (ed.flipV ? -1 : 1) + ')';
    }
    var css = editorFilterCss(ed);
    img.style.filter = css === 'none' ? '' : css;
    var preset = editorPreset(ed);
    var vig = $('#ed-vignette');
    if (vig) vig.style.opacity = preset.vignette ? '1' : '0';
    var tint = $('#ed-tint');
    if (tint) {
      var t = editorTint(ed);
      tint.style.backgroundColor = t ? t.color : 'transparent';
      tint.style.opacity = t ? String(t.opacity) : '0';
    }
  }

  function resetEditor() {
    var ed = State.editor;
    if (!ed) return;
    ed.rot = 0;
    ed.flipH = false;
    ed.flipV = false;
    ed.preset = 'original';
    ed.adjust = editorDefaultAdjust();
    $$('.ed-chip', sheetRoot).forEach(function (c) { c.classList.toggle('selected', c.dataset.filter === 'original'); });
    $$('.ed-slider', sheetRoot).forEach(function (inp) {
      var key = inp.dataset.adjust;
      if (key && ed.adjust[key] != null) inp.value = ed.adjust[key];
      updateEditorControl(inp);
    });
    updateEditorAdjustButtons(ed);
    updateEditorPreview();
  }

  async function saveEditorCopy() {
    var ed = State.editor;
    if (!ed || ed.saving) return;
    ed.saving = true;
    var item = ed.item;
    var saveBtn = $('[data-action="ed-save"]', sheetRoot);
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
    function resetSave() {
      ed.saving = false;
      if (saveBtn && document.body.contains(saveBtn)) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save copy';
      }
    }
    var preview = $('#ed-preview');
    if (preview) updateEditorPreview();
    if (!isDeviceItem(item) && Media.needsNative(item.name, item.mime)) {
      await ensureNativeDecoded(item);
    }
    var fullSrc = editorFullUrl(item);
    var img = await new Promise(function (resolve) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { resolve(null); };
      im.src = fullSrc;
      if (im.complete && im.naturalWidth) resolve(im);
    });
    if (!img || !img.naturalWidth) { resetSave(); toast('Could not load this image'); return; }
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var swap = ed.rot % 180 !== 0;
    var cw = swap ? ih : iw, ch = swap ? iw : ih;
    var canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    var ctx = canvas.getContext('2d');
    if (!ctx) { resetSave(); toast('Could not edit this image'); return; }
    var css = editorFilterCss(ed);
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate(ed.rot * Math.PI / 180);
    ctx.scale(ed.flipH ? -1 : 1, ed.flipV ? -1 : 1);
    if (css !== 'none' && 'filter' in ctx) ctx.filter = css;
    try { ctx.drawImage(img, -iw / 2, -ih / 2, iw, ih); } catch (e) { resetSave(); toast('Could not edit this image'); return; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if ('filter' in ctx) ctx.filter = 'none';
    var tint = editorTint(ed);
    if (tint) {
      ctx.globalCompositeOperation = 'soft-light';
      ctx.globalAlpha = tint.opacity;
      ctx.fillStyle = tint.color;
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    if (editorPreset(ed).vignette) {
      var cx = cw / 2, cy = ch / 2;
      var outer = Math.sqrt(cx * cx + cy * cy);
      var g = ctx.createRadialGradient(cx, cy, outer * 0.38, cx, cy, outer);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.74)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, cw, ch);
    }
    var blob = await new Promise(function (resolve) { canvas.toBlob(function (b) { resolve(b); }, 'image/jpeg', 0.92); });
    if (!blob) { resetSave(); toast('Failed to save image'); return; }
    var base = String(item.name || 'photo').replace(/\.[^.]+$/, '');
    var newId = Media.hash([item.id, Date.now(), 'edited'].join('|'));
    var newItem = {
      id: newId, name: base + '_edited.jpg', kind: 'image', mime: 'image/jpeg', size: blob.size,
      date: Date.now(), addedAt: Date.now(), album: item.album || 'Imports', width: cw, height: ch,
      favorite: false, source: 'edit', blob: blob
    };
    try {
      await Store.putItem(newItem);
    } catch (e) {
      resetSave();
      toast('Could not save image');
      return;
    }
    State.items.push(newItem);
    rebuildIndex();
    State.editor = null;
    closeSheet();
    renderAll(true);
    toast('Image saved to ' + newItem.album);
  }

  function openRenameSheet(item) {
    openSheet({
      title: 'Rename',
      body: '<div class="sheet-textinput-wrap"><input id="rename-input" class="sheet-textinput" value="' + escHtml(item.name) + '" aria-label="New name"></div>',
      actions: '<button class="sheet-btn ghost" type="button" data-action="close-sheet">Cancel</button>' +
        '<button class="sheet-btn filled" type="button" data-action="rename-save">Save</button>'
    });
    State.sheet.onRenameSave = async function () {
      var inp = $('#rename-input');
      var name = inp ? String(inp.value || '').trim() : '';
      if (!name) { toast('Name cannot be empty'); return; }
      var it = currentViewerItem();
      if (!it || it.name === name) return;
      it.name = name;
      await Store.putItems([it]);
      closeSheet();
      updateViewerFilename();
      renderAll(true);
      toast('Renamed to “' + name + '”');
    };
  }

  async function setAsCover(item) {
    if (!item || !item.album) { toast('This item has no album'); return; }
    var a = getAlbums(null, { hidden: albumIsHidden(item.album) }).filter(function (x) { return x.name === item.album; })[0];
    if (!a) { toast('Album not found'); return; }
    State.settings.albumCovers = State.settings.albumCovers || {};
    State.settings.albumCovers[item.album] = item.id;
    await commitSettings();
    renderAll(true);
    toast('“' + item.name + '” set as the cover of “' + item.album + '”');
  }


  async function viewerShare() {
    var item = currentViewerItem();
    if (!item) return;
    await shareItems([item]);
  }

  /* --------------------------- Gestures ----------------------------- */
  var pointers = new Map();
  var gesture = null;
  var tapTimer = null;
  var lastTapTime = 0, lastTapX = 0, lastTapY = 0;

  function resetGesture() {
    pointers.clear();
    gesture = null;
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
    lastTapTime = 0;
  }

  function isViewerImageTarget(target) {
    if (!State.viewer) return false;
    if (target.closest('button, video')) return false;
    var item = currentViewerItem();
    return !!(item && item.kind === 'image');
  }

  function onStagePointerDown(e) {
    if (!isViewerImageTarget(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stageEl.setPointerCapture(e.pointerId); } catch (err) {}
    var v = State.viewer;
    if (pointers.size === 1) {
      gesture = {
        mode: v.zoom.scale > 1.02 ? 'pan' : 'idle',
        startX: e.clientX, startY: e.clientY,
        startT: performance.now(),
        startTx: v.zoom.tx, startTy: v.zoom.ty,
        startScale: v.zoom.scale,
        moved: 0, dx: 0, dy: 0, axis: '', multi: false
      };
    } else if (pointers.size === 2 && gesture) {
      var pts = Array.from(pointers.values());
      var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      gesture.mode = 'pinch';
      gesture.multi = true;
      gesture.startDist = dist;
      gesture.startScale = v.zoom.scale;
      gesture.startTx = v.zoom.tx;
      gesture.startTy = v.zoom.ty;
      gesture.dx = 0; gesture.dy = 0;
    }
  }

  function onStagePointerMove(e) {
    if (!pointers.has(e.pointerId) || !gesture || !State.viewer) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    var zoom = State.viewer.zoom;
    if (gesture.mode === 'pinch' && pointers.size >= 2) {
      var pts = Array.from(pointers.values());
      var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      var scale = gesture.startScale * (dist / gesture.startDist);
      setZoom(scale, gesture.startTx, gesture.startTy, true);
      gesture.moved = Math.max(gesture.moved, 10);
      return;
    }
    var dx = e.clientX - gesture.startX;
    var dy = e.clientY - gesture.startY;
    gesture.dx = dx; gesture.dy = dy;
    if (gesture.mode === 'pan') {
      setZoom(zoom.scale, gesture.startTx + dx, gesture.startTy + dy, true);
      gesture.moved = Math.max(gesture.moved, Math.abs(dx) + Math.abs(dy));
    } else if (gesture.mode === 'idle') {
      gesture.moved = Math.max(gesture.moved, Math.abs(dx) + Math.abs(dy));
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 6) {
        gesture.axis = 'y';
        var pull = Math.max(0, dy);
        wrapEl.style.transition = 'none';
        wrapEl.style.transform = 'translate3d(0, ' + (pull * 0.5) + 'px, 0)';
        wrapEl.style.opacity = String(Math.max(0.4, 1 - pull / 520));
      } else if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) {
        gesture.axis = 'x';
        wrapEl.style.transition = 'none';
        wrapEl.style.transform = 'translate3d(' + (dx * 0.85) + 'px, 0, 0)';
        wrapEl.style.opacity = '1';
      }
    }
  }

  function finishWrapDrag() {
    wrapEl.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
    wrapEl.style.transform = '';
    wrapEl.style.opacity = '';
  }

  function onStagePointerEnd(e) {
    if (!pointers.has(e.pointerId)) { if (gesture && gesture.mode === 'pinch') {} return; }
    pointers.delete(e.pointerId);
    if (!gesture || !State.viewer) { resetGesture(); return; }
    if (pointers.size > 0) {
      var p = pointers.values().next().value;
      var g0 = gesture;
      g0.mode = State.viewer.zoom.scale > 1.02 ? 'pan' : 'idle';
      g0.startX = p.x; g0.startY = p.y;
      g0.startTx = State.viewer.zoom.tx; g0.startTy = State.viewer.zoom.ty;
      g0.startScale = State.viewer.zoom.scale;
      g0.dx = 0; g0.dy = 0;
      return;
    }
    var g = gesture;
    gesture = null;
    var v = State.viewer;
    var cancelled = e.type === 'pointercancel';

    if (g.mode === 'pinch' || g.mode === 'pan') {
      if (v.zoom.scale < 1.05) setZoom(1, 0, 0, false);
      return;
    }

    var movedX = g.dx, movedY = g.dy;
    if (!cancelled && Math.abs(movedX) > 56 && Math.abs(movedX) > Math.abs(movedY) * 1.25) {
      finishWrapDrag();
      viewerStep(movedX < 0 ? 1 : -1, { anim: 'slide' });
      return;
    }
    if (!cancelled && movedY > 100 && Math.abs(movedY) > Math.abs(movedX)) {
      finishWrapDrag();
      closeViewer();
      return;
    }
    finishWrapDrag();
    if (cancelled || g.multi || g.moved > 10) return;

    /* Tap / double-tap */
    var now = performance.now();
    if (now - lastTapTime < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
      if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
      lastTapTime = 0;
      toggleZoomAt(e.clientX, e.clientY);
    } else {
      lastTapTime = now; lastTapX = e.clientX; lastTapY = e.clientY;
      var wasSlideshow = v.slideshow.active;
      if (tapTimer) clearTimeout(tapTimer);
      tapTimer = setTimeout(function () {
        tapTimer = null;
        if (!State.viewer) return;
        if (wasSlideshow) stopSlideshow();
        else toggleViewerChrome();
      }, 250);
    }
  }

  function onVideoDoubleTap(e) {
    if (!State.viewer) return;
    var item = currentViewerItem();
    if (!item || item.kind !== 'video') return;
    var vid = wrapEl.querySelector('video');
    if (!vid) return;
    var rect = stageEl.getBoundingClientRect();
    if (!rect.width) return;
    var ratio = (e.clientX - rect.left) / rect.width;
    var skip = Number(State.settings.fastForwardSeconds) || 10;
    if (ratio < 0.4) {
      vid.currentTime = Math.max(0, (vid.currentTime || 0) - skip);
      toast('Rewind ' + skip + 's', null, null, 900);
    } else if (ratio > 0.6) {
      var end = isFinite(vid.duration) ? vid.duration : (vid.currentTime || 0) + skip;
      vid.currentTime = Math.min(end, (vid.currentTime || 0) + skip);
      toast('Fast forward ' + skip + 's', null, null, 900);
    }
  }

  function onStageWheel(e) {
    if (!State.viewer) return;
    if (e.target.closest('video, button')) return;
    var img = wrapEl.querySelector('.viewer-img');
    if (!img) return;
    e.preventDefault();
    var v = State.viewer;
    var factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    var next = Math.min(6, Math.max(1, v.zoom.scale * factor));
    if (next <= 1.02) { setZoom(1, 0, 0, false); return; }
    var rect = stageEl.getBoundingClientRect();
    var px = e.clientX - rect.left - rect.width / 2;
    var py = e.clientY - rect.top - rect.height / 2;
    var ratio = next / v.zoom.scale;
    setZoom(next, v.zoom.tx * ratio + px * (1 - ratio), v.zoom.ty * ratio + py * (1 - ratio), false);
  }

  /* ------------------------------------------------------------------ */
  /* Album context menu & delete flow                                    */
  /* ------------------------------------------------------------------ */
  function splitItemIds(ids) {
    var appIds = [], devIds = [];
    (ids || []).forEach(function (id) {
      if (State.devById.has(id)) devIds.push(id);
      else if (State.byId.has(id)) appIds.push(id);
    });
    return { appIds: appIds, devIds: devIds };
  }

  /** Deletes a mixed selection: device items via the system dialog first, then local items. */
  async function deleteSelectedItems(ids) {
    var parts = splitItemIds(ids);
    var finishLocal = async function () {
      if (parts.appIds.length) {
        await trashItems(parts.appIds);
        renderAll(true);
      }
    };
    if (parts.devIds.length) {
      nativeMediaDelete(parts.devIds, function () { finishLocal(); });
    } else {
      await finishLocal();
    }
  }

  /** Shared album deletion: device items are deleted from the device, added items go to Trash. */
  function runAlbumDelete(name, ids, onFinished) {
    var parts = splitItemIds(ids);
    var finish = async function () {
      if (parts.appIds.length) await trashItems(parts.appIds, { silent: true, confirm: false });
      onFinished();
    };
    if (parts.devIds.length) {
      nativeMediaDelete(parts.devIds, function () { finish(); }, true);
    } else {
      finish();
    }
  }

  function deleteAlbumFlow(name) {
    var ids = liveItems().filter(function (i) { return i.album === name; }).map(function (i) { return i.id; });
    if (!ids.length) return;
    var parts = splitItemIds(ids);
    var usingTrash = !!State.settings.trashEnabled;
    var detail = '';
    if (parts.devIds.length && parts.appIds.length) {
      detail = parts.devIds.length + ' item' + (parts.devIds.length === 1 ? '' : 's') + ' will be deleted from this device and ' + parts.appIds.length + ' ' + (usingTrash ? 'moved to Trash' : 'permanently deleted') + '.';
    } else if (parts.devIds.length) {
      detail = 'All ' + parts.devIds.length + ' item' + (parts.devIds.length === 1 ? '' : 's') + ' in “' + name + '” will be deleted from this device. This cannot be undone.';
    } else {
      detail = 'All ' + ids.length + ' item' + (ids.length === 1 ? '' : 's') + ' in “' + name + '” will be ' + (usingTrash ? 'moved to Trash.' : 'permanently deleted.');
    }
    confirmSheet({
      title: 'Delete album?',
      message: detail,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async function () {
        var pins = State.settings.pinnedAlbums || [];
        if (pins.indexOf(name) !== -1) {
          State.settings.pinnedAlbums = pins.filter(function (p) { return p !== name; });
          await commitSettings();
        }
        if (State.settings.hiddenAlbums && State.settings.hiddenAlbums.indexOf(name) !== -1) {
          State.settings.hiddenAlbums = State.settings.hiddenAlbums.filter(function (p) { return p !== name; });
          await commitSettings();
        }
        if (State.settings.shownAlbums && State.settings.shownAlbums.indexOf(name) !== -1) {
          State.settings.shownAlbums = State.settings.shownAlbums.filter(function (p) { return p !== name; });
          await commitSettings();
        }
        if (State.settings.albumCovers && State.settings.albumCovers[name]) {
          delete State.settings.albumCovers[name];
          await commitSettings();
        }
        runAlbumDelete(name, ids, function () {
          if (State.route.name === 'album' && State.route.album === name) { goBackToTabs(); toast('Album deleted'); }
          else { renderAll(true); toast('Album deleted'); }
        });
      }
    });
  }

  function openAlbumCardMenu(name) {
    var pinned = (State.settings.pinnedAlbums || []).indexOf(name) !== -1;
    var hidden = albumIsHidden(name);
    var count = liveItems().filter(function (i) { return i.album === name; }).length;
    var body = menuBtn('pin', mi('keep'), pinned ? 'Unpin from top' : 'Pin to top', pinned ? 'Show with recent albums' : 'Keep this album at the top of Albums') +
      menuBtn('visibility', mi(hidden ? 'visibility' : 'visibility_off'), hidden ? 'Show album' : 'Hide album', hidden ? 'Show this album in Albums again' : 'Move this album to the Hidden section') +
      menuBtn('delete', mi('delete_outline'), 'Delete album', 'Remove all ' + count + ' item' + (count === 1 ? '' : 's'), 'danger');
    openSheet({ title: name, body: body });
    State.sheet.onMenuPick = async function (val) {
      if (val === 'pin') {
        var pins = State.settings.pinnedAlbums || [];
        if (pinned) pins = pins.filter(function (p) { return p !== name; });
        else pins = [name].concat(pins);
        State.settings.pinnedAlbums = pins;
        await commitSettings();
        renderAll(true);
        toast(pinned ? 'Album unpinned' : 'Album pinned to top');
      } else if (val === 'visibility') {
        await setAlbumHidden(name, !hidden);
        renderAll(true);
        toast(hidden ? 'Album shown' : 'Album hidden');
      } else if (val === 'delete') {
        deleteAlbumFlow(name);
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Click handling                                                      */
  /* ------------------------------------------------------------------ */
  var suppressClickUntil = 0;

  function handleTileClick(el) {
    if (Date.now() < suppressClickUntil) return;
    var id = el.dataset.id;
    if (!id || !State.byId.has(id)) return;
    if (State.selection) {
      if (suppressClickUntil) {
        /* after long-press entry, first click just closes the gesture */
      }
      toggleSelect(id);
      return;
    }
    var ids = currentVisibleItems().map(function (i) { return i.id; });
    var idx = ids.indexOf(id);
    if (idx === -1) { ids = [id]; idx = 0; }
    openViewer(ids, idx, State.route.name === 'trash' ? 'trash' : 'media');
  }

  async function onDocumentClick(e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var action = el.dataset.action;

    switch (action) {
      case 'tab': goTab(el.dataset.tab); return;
      case 'open-album':
        if (Date.now() < suppressClickUntil) return;
        openAlbum(el.dataset.album);
        return;
      case 'reveal-hidden':
        State.hiddenRevealed = true;
        State.lastTabsTab = 'albums';
        State.route = { name: 'tabs', tab: 'albums' };
        renderAll(true);
        return;
      case 'lock-hidden':
        State.hiddenRevealed = false;
        State.selection = null;
        renderAll(true);
        toast('Hidden folders locked');
        return;
      case 'open-favorites':
        if (Date.now() < suppressClickUntil) return;
        openFavorites();
        return;
      case 'tile': handleTileClick(el); return;
      case 'go-back': goBackRoute(); return;
      case 'exit-selection': exitSelection(); return;
      case 'select-all': {
        var s = State.selection; if (!s) return;
        var vis = currentVisibleItems();
        if (allVisibleSelected()) s.ids.clear();
        else vis.forEach(function (i) { s.ids.add(i.id); });
        renderAll(true);
        return;
      }
      case 'share-selected': {
        var items = selectedItems();
        if (!items.length) return;
        await shareItems(items);
        return;
      }
      case 'favorite-selected': {
        var sel = selectedItems();
        if (!sel.length) return;
        var makeFav = !sel.every(function (i) { return i.favorite; });
        await setItemsFavorite(sel, makeFav);
        exitSelection(true);
        renderAll(true);
        toast(makeFav ? 'Added ' + sel.length + ' item' + (sel.length === 1 ? '' : 's') + ' to favorites' : 'Removed from favorites');
        return;
      }
      case 'delete-selected': {
        if (!State.selection) return;
        var delIds = Array.from(State.selection.ids);
        State.selection = null;
        await deleteSelectedItems(delIds);
        renderAll(true);
        return;
      }
      case 'delete-selected-forever': {
        if (!State.selection) return;
        var foreverIds = Array.from(State.selection.ids);
        if (!foreverIds.length) return;
        confirmSheet({
          title: 'Delete permanently?',
          message: foreverIds.length + ' item' + (foreverIds.length === 1 ? '' : 's') + ' will be permanently deleted. This cannot be undone.',
          confirmLabel: 'Delete',
          danger: true,
          onConfirm: async function () {
            await permanentlyDelete(foreverIds);
            State.selection = null;
            renderAll(true);
            toast('Deleted permanently');
          }
        });
        return;
      }
      case 'restore-selected': {
        if (!State.selection) return;
        var restIds = Array.from(State.selection.ids);
        if (!restIds.length) return;
        State.selection = null;
        await restoreItems(restIds);
        return;
      }
      case 'open-search': openSearch(); return;
      case 'close-search': closeSearch(); return;
      case 'clear-search':
        if ($('#search-input')) clearSearchInput();
        else { State.search = { active: false, query: '' }; renderAll(true); }
        return;
      case 'open-camera': openCamera(); return;
      case 'request-media-access': requestMediaAccessFlow(); return;
      case 'choose-folder': chooseFolder(); return;
      case 'pick-files': pickFiles(); return;
      case 'open-sort': openSortSheet(); return;
      case 'open-main-menu': openMainMenu(); return;
      case 'open-album-menu': openAlbumMenu(); return;
      case 'open-trash-menu': openTrashMenu(); return;
      case 'open-trash': openTrash(); return;
      case 'empty-trash': confirmEmptyTrash(); return;
      case 'open-help': openHelp(); return;
      case 'open-adfree': openAdFree(); return;
      case 'toggle-select-mode': {
        if (State.selection) { exitSelection(); }
        else {
          var ids = routeAllIds();
          if (!ids.length) { toast('No items to select'); return; }
          enterSelection(ids, 'media');
        }
        return;
      }
      case 'open-selection-menu': openSelectionMenu(); return;
      case 'album-target': {
        var tgt = State.sheet && State.sheet.onPick;
        var albumName = el.dataset.album;
        closeSheet();
        if (tgt) tgt(albumName);
        return;
      }
      case 'rename-save': {
        var rs = State.sheet && State.sheet.onRenameSave;
        closeSheet();
        if (rs) rs();
        return;
      }
      case 'popup-pick': {
        var popFn = State.sheet && State.sheet.onPopupPick;
        var popVal = el.dataset.value;
        closeSheet();
        if (popFn) await popFn(popVal);
        return;
      }
      case 'viewer-info-close': hideViewerInfo(); return;
      case 'toggle-layout':
        State.albumLayout = State.albumLayout === 'grid' ? 'list' : 'grid';
        renderAll(true);
        return;
      case 'setting-toggle': await onSettingToggle(el.dataset.key); return;
      case 'setting-open': openSetting(el.dataset.key); return;
      case 'close-sheet': closeSheet(); return;
      case 'sheet-option': {
        var pick = State.sheet && State.sheet.onPick;
        var val = el.dataset.value;
        closeSheet();
        if (pick) await pick(val);
        return;
      }
      case 'sheet-confirm': {
        var confirmFn = State.sheet && State.sheet.onConfirm;
        closeSheet();
        if (confirmFn) await confirmFn();
        return;
      }
      case 'pick-color': {
        var colorPick = State.sheet && State.sheet.onPick;
        var colorVal = el.dataset.color;
        closeSheet();
        if (colorPick) await colorPick(colorVal);
        return;
      }
      case 'menu-pick': {
        var menuFn = State.sheet && State.sheet.onMenuPick;
        var menuVal = el.dataset.value;
        closeSheet();
        if (menuFn) await menuFn(menuVal);
        return;
      }
      case 'folder-toggle': {
        var sh = State.sheet;
        if (sh && sh.tempExclude) {
          var folder = el.dataset.folder;
          if (sh.tempExclude.has(folder)) sh.tempExclude.delete(folder); else sh.tempExclude.add(folder);
          if (sh.renderFolders) sh.renderFolders();
        }
        return;
      }
      case 'exclude-save': {
        var saveFn = State.sheet && State.sheet.onSaveExclude;
        closeSheet();
        if (saveFn) await saveFn();
        return;
      }
      case 'cancel-import':
        State.cancelImport = true;
        var pd = progressRoot.querySelector('.progress-detail'); if (pd) pd.textContent = 'Stopping…';
        return;

      /* Viewer */
      case 'close-viewer': closeViewer(); return;
      case 'viewer-prev': viewerStep(-1, { anim: 'slide' }); return;
      case 'viewer-next': viewerStep(1, { anim: 'slide' }); return;
      case 'viewer-favorite': await viewerToggleFavorite(); return;
      case 'viewer-menu': viewerMenu(); return;
      case 'viewer-share': await viewerShare(); return;
      case 'viewer-slideshow': toggleSlideshow(); return;
      case 'viewer-rotate': viewerRotate(); return;
      case 'viewer-delete': await viewerDelete(); return;
      case 'viewer-delete-forever': viewerDeleteForever(); return;
      case 'viewer-restore': await viewerRestore(); return;
      case 'viewer-info': openDetails(currentViewerItem()); return;

      /* Quick editor */
      case 'ed-rotate-left':
        if (State.editor) { State.editor.rot = (State.editor.rot + 270) % 360; updateEditorPreview(); }
        return;
      case 'ed-rotate-right':
        if (State.editor) { State.editor.rot = (State.editor.rot + 90) % 360; updateEditorPreview(); }
        return;
      case 'ed-flip-h':
        if (State.editor) { State.editor.flipH = !State.editor.flipH; updateEditorPreview(); }
        return;
      case 'ed-flip-v':
        if (State.editor) { State.editor.flipV = !State.editor.flipV; updateEditorPreview(); }
        return;
      case 'ed-filter':
        if (State.editor) {
          State.editor.preset = el.dataset.filter || 'original';
          $$('.ed-chip', sheetRoot).forEach(function (c) { c.classList.toggle('selected', c.dataset.filter === State.editor.preset); });
          updateEditorPreview();
        }
        return;
      case 'ed-adjust-toggle': setEditorAdjustOpen(el.dataset.adjustKey); return;
      case 'ed-reset': resetEditor(); return;
      case 'ed-save': saveEditorCopy(); return;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Long press / context menu                                           */
  /* ------------------------------------------------------------------ */
  var pressTimer = null;
  var pressInfo = null;

  function cancelPress() {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    pressInfo = null;
  }

  function beginLongPress(target) {
    var card = target.closest('.album-card');
    if (card && card.dataset.album) {
      var name = card.dataset.album;
      suppressClickUntil = Date.now() + 700;
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
      openAlbumCardMenu(name);
      return;
    }
    var tile = target.closest('.tile');
    if (tile) {
      var id = tile.dataset.id;
      if (!id) return;
      suppressClickUntil = Date.now() + 700;
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
      if (State.selection) {
        if (!State.selection.ids.has(id)) toggleSelect(id);
      } else {
        enterSelection([id], State.route.name === 'trash' ? 'trash' : 'media');
      }
    }
  }

  function bindLongPress() {
    mainEl.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      var target = e.target.closest('[data-longpress]');
      if (!target) return;
      cancelPress();
      pressInfo = { x: e.clientX, y: e.clientY, target: target };
      pressTimer = setTimeout(function () {
        pressTimer = null;
        var info = pressInfo;
        pressInfo = null;
        if (info) beginLongPress(info.target);
      }, 480);
    });
    mainEl.addEventListener('pointermove', function (e) {
      if (!pressInfo) return;
      if (Math.hypot(e.clientX - pressInfo.x, e.clientY - pressInfo.y) > 9) cancelPress();
    });
    mainEl.addEventListener('pointerup', cancelPress);
    mainEl.addEventListener('pointercancel', cancelPress);
    mainEl.addEventListener('scroll', cancelPress, { passive: true });
    mainEl.addEventListener('contextmenu', function (e) {
      var target = e.target.closest('[data-longpress]');
      if (!target) return;
      e.preventDefault();
      beginLongPress(target);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Global events                                                       */
  /* ------------------------------------------------------------------ */
  function handleEscape() {
    if (State.sheet) { closeSheet(); return true; }
    if (State.viewer) {
      if (State.viewer.info) hideViewerInfo();
      else if (State.viewer.slideshow.active) stopSlideshow();
      else closeViewer();
      return true;
    }
    if (State.search.active) { closeSearch(); return true; }
    if (State.selection) { exitSelection(); return true; }
    if (State.route.name !== 'tabs') { goBackRoute(); return true; }
    return false;
  }

  function bindEvents() {
    document.addEventListener('click', onDocumentClick);

    document.addEventListener('input', function (e) {
      var target = e.target;
      if (target && target.id === 'search-input') {
        State.search.query = target.value;
        var clr = $('.search-clear');
        if (clr) clr.hidden = !target.value;
        renderMainOnly();
        return;
      }
      if (target && target.classList && target.classList.contains('ed-slider') && State.editor) {
        var key = target.dataset.adjust;
        var val = Number(target.value);
        if (!key || !isFinite(val)) return;
        State.editor.adjust[key] = val;
        updateEditorControl(target);
        updateEditorPreview();
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (handleEscape()) e.preventDefault();
        return;
      }
      if (!State.viewer) return;
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); viewerStep(-1, { anim: 'slide' }); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); viewerStep(1, { anim: 'slide' }); }
      else if (e.key === ' ' && tag !== 'BUTTON' && tag !== 'VIDEO') {
        e.preventDefault();
        if (State.viewer.slideshow.active) stopSlideshow(); else startSlideshow();
      }
    });

    window.addEventListener('popstate', function (e) {
      if (State.sheet || State.viewer || State.search.active || State.selection) {
        handleEscape();
        history.pushState({ route: State.route }, '');
        return;
      }
      var route = (e.state && e.state.route) ? e.state.route : { name: 'tabs', tab: State.lastTabsTab || 'albums' };
      State.route = route;
      if (route.name === 'tabs') State.lastTabsTab = route.tab;
      applyRouteChange();
    });

    var filePicker = $('#file-picker');
    filePicker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(filePicker.files || []);
      filePicker.value = '';
      handleFileInput(files);
    });
    var folderPicker = $('#folder-picker');
    folderPicker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(folderPicker.files || []);
      folderPicker.value = '';
      handleFolderInput(files);
    });
    var cameraPicker = $('#camera-picker');
    cameraPicker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(cameraPicker.files || []);
      cameraPicker.value = '';
      handleCameraInput(files);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { persistSettings(); }
      else { purgeExpiredTrash().catch(function () {}); }
    });
    window.addEventListener('pagehide', function () { Store.saveSettings(State.settings).catch(function () {}); });

    if (window.matchMedia) {
      try {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
          if (State.settings.themeMode === 'system') applyTheme();
        });
      } catch (e) {}
    }

    /* Viewer stage gestures */
    stageEl.addEventListener('pointerdown', onStagePointerDown);
    stageEl.addEventListener('pointermove', onStagePointerMove);
    stageEl.addEventListener('pointerup', onStagePointerEnd);
    stageEl.addEventListener('pointercancel', onStagePointerEnd);
    stageEl.addEventListener('wheel', onStageWheel, { passive: false });
    stageEl.addEventListener('dblclick', onVideoDoubleTap);
    var showNote = $('#viewer-slideshow-note');
    if (showNote) {
      showNote.addEventListener('click', function (e) {
        e.stopPropagation();
        if (State.viewer && State.viewer.slideshow.active) stopSlideshow();
      });
    }

    bindLongPress();
  }

  /* ------------------------------------------------------------------ */
  /* Init                                                                */
  /* ------------------------------------------------------------------ */
  async function init() {
    mainEl = $('#main');
    headerEl = $('#app-header');
    tabbarEl = $('#tabbar');
    viewerEl = $('#viewer');
    stageEl = $('#viewer-stage');
    wrapEl = $('#viewer-media-wrap');
    sheetRoot = $('#sheet-root');
    progressRoot = $('#progress-root');
    selectionBarEl = $('#selection-bar');

    bindEvents();

    try { await Store.open(); } catch (e) {}
    State.settings = await Store.loadSettings();
    State.items = await Store.getAllItems();
    rebuildIndex();
    try {
      var savedFavs = await Store.getKV('deviceFavorites');
      if (Array.isArray(savedFavs)) State.deviceFavs = new Set(savedFavs.filter(function (x) { return typeof x === 'string'; }));
    } catch (e) {}
    try { State.roots = await Store.getRoots(); } catch (e) { State.roots = []; }
    if (!Array.isArray(State.roots)) State.roots = [];
    applyTheme();

    try { await purgeExpiredTrash(); } catch (e) {}
    try { State.cache = await Store.thumbStats(); } catch (e) { State.cache = { count: 0, size: 0 }; }

    var initial = State.settings.initialScreen || 'albums';
    if (['albums', 'photos', 'videos', 'settings'].indexOf(initial) === -1) initial = 'albums';
    State.route = { name: 'tabs', tab: initial };
    State.lastTabsTab = initial;
    if (history.state && history.state.route) history.replaceState({ route: State.route }, '');
    else history.pushState({ route: State.route }, '');

    State.ready = true;
    renderAll(false);
    /* Device media: auto-load every photo and video when access was already granted. */
    if (hasNativeMedia()) {
      State.media.access = readDeviceAccess();
      if (State.media.access !== 'none') {
        loadDeviceMedia({ silent: true }).catch(function () {});
      }
    }
    setInterval(function () { purgeExpiredTrash().catch(function () {}); }, 3600000);
  }

  /* Bridge for the Android WebView wrapper: returns true when the app handled Back itself. */
  window.__galleryBack = function () {
    if (State.sheet || State.viewer || State.search.active || State.selection) { handleEscape(); return true; }
    if (State.route.name !== 'tabs') { goBackRoute(); return true; }
    return false;
  };

  /* Called by the Android wrapper when the app resumes (e.g. back from system settings or permission dialog). */
  window.__galleryMediaResume = function () {
    if (!State.ready || !hasNativeMedia()) return;
    if (mediaResumeTimer) clearTimeout(mediaResumeTimer);
    mediaResumeTimer = setTimeout(function () {
      mediaResumeTimer = null;
      if (!State.ready || !hasNativeMedia()) return;
      var access = readDeviceAccess();
      if (access === 'none') {
        if (State.media.access !== 'none' || State.device.length) {
          State.media.access = 'none';
          State.media.loaded = false;
          State.media.count = 0;
          State.device = [];
          rebuildIndex();
          renderAll(true);
        }
        return;
      }
      State.media.access = access;
      loadDeviceMedia({ silent: true }).catch(function () {});
    }, 400);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
