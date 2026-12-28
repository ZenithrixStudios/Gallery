/* Gallery — local persistence layer.
 * Everything is stored on-device in IndexedDB. No network, no accounts, no demo records. */
(function (global) {
  'use strict';

  var DB_NAME = 'gallery-local-db';
  var DB_VERSION = 1;

  var THEME_COLORS = [
    { name: 'Blue', bright: '#03A9F4', accent: '#0277BD' },
    { name: 'Purple', bright: '#AB47BC', accent: '#7B1FA2' },
    { name: 'Pink', bright: '#EC407A', accent: '#C2185B' },
    { name: 'Red', bright: '#EF5350', accent: '#C62828' },
    { name: 'Orange', bright: '#FFA726', accent: '#EF6C00' },
    { name: 'Green', bright: '#66BB6A', accent: '#2E7D32' },
    { name: 'Teal', bright: '#26C6DA', accent: '#00838F' },
    { name: 'Indigo', bright: '#7986CB', accent: '#3949AB' }
  ];

  var DEFAULT_SETTINGS = {
    themeMode: 'auto',            // dark | light | system | auto
    themeColor: '#03A9F4',        // bright swatch; matching accent comes from THEME_COLORS
    trashEnabled: true,
    trashRetentionDays: 60,
    excludeFolders: [],
    hiddenAlbums: [],
    shownAlbums: [],
    rememberProgress: true,
    videoLoop: 'all',             // all | one | off
    defaultSort: 'newest',        // newest | oldest | name_asc | name_desc | largest
    initialScreen: 'albums',      // albums | photos | videos | settings
    columnCount: 4,               // grid columns: 2 | 3 | 4 | 5
    maxBrightness: false,
    slideshowInterval: 3,         // seconds
    slideshowTransition: 'natural', // natural | fade | slide | zoom | none
    slideshowRandom: false,
    cachePreviews: true,
    showFilename: false,
    fastForwardSeconds: 10,
    pinnedAlbums: [],
    albumCovers: {},
    videoProgress: {},
    adFree: false
  };

  var ITEM_FIELDS = [
    'id', 'name', 'kind', 'mime', 'size', 'date', 'album', 'width', 'height',
    'duration', 'favorite', 'trashedAt', 'addedAt', 'source', 'blob', 'handle',
    'rootId', 'relPath'
  ];

  var dbPromise = null;
  var memory = null;

  function useMemory() {
    if (!memory) {
      memory = {
        items: new Map(),
        thumbs: new Map(),
        roots: new Map(),
        kv: new Map(),
        settings: null
      };
    }
    return memory;
  }

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      var request;
      try {
        request = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('roots')) db.createObjectStore('roots', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      };
      request.onsuccess = function () {
        var db = request.result;
        db.onversionchange = function () { try { db.close(); } catch (e) {} };
        resolve(db);
      };
      request.onerror = function () { reject(request.error || new Error('Could not open database')); };
      request.onblocked = function () { reject(new Error('Database blocked')); };
    }).catch(function (err) {
      useMemory();
      dbPromise = Promise.resolve(null);
      return null;
    });
    return dbPromise;
  }

  function requestResult(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('Transaction failed')); };
      tx.onabort = function () { reject(tx.error || new Error('Transaction aborted')); };
    });
  }

  function itemRecord(item) {
    var out = {};
    for (var i = 0; i < ITEM_FIELDS.length; i++) {
      var key = ITEM_FIELDS[i];
      var value = item[key];
      if (value === undefined || value === null) continue;
      if (key === 'blob' && !(value instanceof Blob)) continue;
      out[key] = value;
    }
    return out;
  }

  function cleanSettings(settings) {
    var out = Object.assign(cloneDefaults(), settings || {});
    if (!Array.isArray(out.pinnedAlbums)) out.pinnedAlbums = [];
    if (!Array.isArray(out.excludeFolders)) out.excludeFolders = [];
    if (!Array.isArray(out.hiddenAlbums)) out.hiddenAlbums = [];
    if (!Array.isArray(out.shownAlbums)) out.shownAlbums = [];
    if (!out.albumCovers || typeof out.albumCovers !== 'object' || Array.isArray(out.albumCovers)) out.albumCovers = {};
    if (!out.videoProgress || typeof out.videoProgress !== 'object') out.videoProgress = {};
    // Guard against old or invalid values
    if (['dark', 'light', 'system', 'auto'].indexOf(out.themeMode) === -1) out.themeMode = 'auto';
    if (['1','2','3','4','5','6','7','8','9','10'].indexOf(String(out.columnCount)) === -1) out.columnCount = 4;
    else out.columnCount = Number(out.columnCount);
    if (['natural', 'fade', 'slide', 'zoom', 'none'].indexOf(out.slideshowTransition) === -1) out.slideshowTransition = 'natural';
    if (['albums', 'photos', 'videos', 'settings'].indexOf(out.initialScreen) === -1) out.initialScreen = 'albums';
    if (['all', 'one', 'off'].indexOf(out.videoLoop) === -1) out.videoLoop = 'all';
    if (typeof out.themeColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(out.themeColor)) out.themeColor = DEFAULT_SETTINGS.themeColor;
    out.showFilename = !!out.showFilename;
    delete out.highestQuality;
    if ([5, 10, 15, 30, 60].indexOf(Number(out.fastForwardSeconds)) === -1) out.fastForwardSeconds = 10;
    else out.fastForwardSeconds = Number(out.fastForwardSeconds);
    if ([10, 30, 60].indexOf(Number(out.trashRetentionDays)) === -1) out.trashRetentionDays = 60;
    else out.trashRetentionDays = Number(out.trashRetentionDays);
    if ([3, 5, 10, 14, 20, 30, 60].indexOf(Number(out.slideshowInterval)) === -1) out.slideshowInterval = 3;
    else out.slideshowInterval = Number(out.slideshowInterval);
    return out;
  }

  function rootRecord(root) {
    return { id: root.id, name: root.name, handle: root.handle, addedAt: root.addedAt || Date.now() };
  }

  var Store = {
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    THEME_COLORS: THEME_COLORS,
    defaults: cloneDefaults,
    cleanSettings: cleanSettings,

    async open() {
      await openDB();
    },

    async isMemoryOnly() {
      var db = await openDB();
      return !db;
    },

    async loadSettings() {
      var db = await openDB();
      if (!db) return cloneDefaults();
      try {
        var tx = db.transaction('kv', 'readonly');
        var rec = await requestResult(tx.objectStore('kv').get('settings'));
        return cleanSettings(rec && rec.value);
      } catch (err) {
        return cloneDefaults();
      }
    },

    async saveSettings(settings) {
      var db = await openDB();
      if (!db) return;
      var value = JSON.parse(JSON.stringify(settings));
      var tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ key: 'settings', value: value });
      await txDone(tx);
    },

    async getAllItems() {
      var db = await openDB();
      if (!db) return Array.from(useMemory().items.values());
      try {
        var tx = db.transaction('items', 'readonly');
        return await requestResult(tx.objectStore('items').getAll());
      } catch (err) {
        return [];
      }
    },

    async putItem(item) {
      var db = await openDB();
      var rec = itemRecord(item);
      if (!db) { useMemory().items.set(rec.id, rec); return; }
      var tx = db.transaction('items', 'readwrite');
      tx.objectStore('items').put(rec);
      await txDone(tx);
    },

    async putItems(items) {
      if (!items || !items.length) return;
      var db = await openDB();
      if (!db) {
        var mem = useMemory();
        items.forEach(function (item) { mem.items.set(item.id, itemRecord(item)); });
        return;
      }
      var tx = db.transaction('items', 'readwrite');
      var store = tx.objectStore('items');
      items.forEach(function (item) { store.put(itemRecord(item)); });
      await txDone(tx);
    },

    async deleteItems(ids) {
      if (!ids || !ids.length) return;
      var db = await openDB();
      if (!db) {
        var mem = useMemory();
        ids.forEach(function (id) { mem.items.delete(id); mem.thumbs.delete(id); });
        return;
      }
      var tx = db.transaction(['items', 'thumbs'], 'readwrite');
      var items = tx.objectStore('items');
      var thumbs = tx.objectStore('thumbs');
      ids.forEach(function (id) { items.delete(id); thumbs.delete(id); });
      await txDone(tx);
    },

    async getThumb(id) {
      var db = await openDB();
      if (!db) return useMemory().thumbs.get(id) || null;
      try {
        var tx = db.transaction('thumbs', 'readonly');
        return await requestResult(tx.objectStore('thumbs').get(id));
      } catch (err) {
        return null;
      }
    },

    async putThumb(id, blob) {
      var db = await openDB();
      if (!db) {
        useMemory().thumbs.set(id, { id: id, blob: blob, size: blob.size, created: Date.now() });
        return;
      }
      var tx = db.transaction('thumbs', 'readwrite');
      tx.objectStore('thumbs').put({ id: id, blob: blob, size: blob.size, created: Date.now() });
      await txDone(tx);
    },

    async deleteThumb(id) {
      var db = await openDB();
      if (!db) { useMemory().thumbs.delete(id); return; }
      try {
        var tx = db.transaction('thumbs', 'readwrite');
        tx.objectStore('thumbs').delete(id);
        await txDone(tx);
      } catch (err) { /* best effort */ }
    },

    async clearThumbs() {
      var db = await openDB();
      if (!db) {
        var mem = useMemory();
        mem.thumbs.clear();
        return { count: 0, size: 0 };
      }
      var stats = { count: 0, size: 0 };
      try {
        var countTx = db.transaction('thumbs', 'readonly');
        var thumbs = await requestResult(countTx.objectStore('thumbs').getAll());
        thumbs.forEach(function (t) { stats.count++; stats.size += t.size || 0; });
        var tx = db.transaction('thumbs', 'readwrite');
        tx.objectStore('thumbs').clear();
        await txDone(tx);
      } catch (err) { /* ignore */ }
      return stats;
    },

    async thumbStats() {
      var db = await openDB();
      if (!db) {
        var mem = useMemory();
        var stats = { count: 0, size: 0 };
        mem.thumbs.forEach(function (t) { stats.count++; stats.size += t.size || 0; });
        return stats;
      }
      try {
        var tx = db.transaction('thumbs', 'readonly');
        var thumbs = await requestResult(tx.objectStore('thumbs').getAll());
        var out = { count: 0, size: 0 };
        thumbs.forEach(function (t) { out.count++; out.size += t.size || 0; });
        return out;
      } catch (err) {
        return { count: 0, size: 0 };
      }
    },

    async getRoots() {
      var db = await openDB();
      if (!db) return Array.from(useMemory().roots.values());
      try {
        var tx = db.transaction('roots', 'readonly');
        return await requestResult(tx.objectStore('roots').getAll());
      } catch (err) {
        return [];
      }
    },

    async putRoot(root) {
      var db = await openDB();
      var rec = rootRecord(root);
      if (!db) { useMemory().roots.set(rec.id, rec); return; }
      var tx = db.transaction('roots', 'readwrite');
      tx.objectStore('roots').put(rec);
      await txDone(tx);
    },

    async deleteRoot(id) {
      var db = await openDB();
      if (!db) { useMemory().roots.delete(id); return; }
      var tx = db.transaction('roots', 'readwrite');
      tx.objectStore('roots').delete(id);
      await txDone(tx);
    },

    /** Small key-value store for device-media preferences (e.g. device favorites). */
    async getKV(key) {
      var db = await openDB();
      if (!db) { var mem = useMemory(); return mem.kv.has(key) ? mem.kv.get(key) : null; }
      try {
        var tx = db.transaction('kv', 'readonly');
        var rec = await requestResult(tx.objectStore('kv').get(key));
        return rec ? rec.value : null;
      } catch (err) {
        return null;
      }
    },

    async setKV(key, value) {
      var db = await openDB();
      if (!db) { useMemory().kv.set(key, value); return; }
      var tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ key: key, value: value });
      await txDone(tx);
    }
  };

  global.GalleryStore = Store;
})(window);
