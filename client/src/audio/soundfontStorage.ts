const DB_NAME = 'muse-sync-soundfonts';
const DB_VERSION = 2;

const LEGACY_STORE = 'custom-sf2';
const LEGACY_KEY = 'user-custom';

const CATALOG_CACHE_STORE = 'cached-catalog';
const CUSTOM_BANKS_STORE = 'user-custom-banks';

export interface StoredCatalogSoundFont {
  id: string;
  name: string;
  fileName: string;
  size: number;
  cachedAt: number;
  data: ArrayBuffer;
}

export interface CatalogCacheMeta {
  id: string;
  name: string;
  fileName: string;
  size: number;
  cachedAt: number;
}

export interface StoredCustomSoundFont {
  id: string;
  name: string;
  size: number;
  updatedAt: number;
  data: ArrayBuffer;
}

export interface CustomSoundFontMeta {
  id: string;
  name: string;
  size: number;
  updatedAt: number;
}

export interface SoundFontStorageSummary {
  cachedCatalog: CatalogCacheMeta[];
  customBanks: CustomSoundFontMeta[];
  catalogCacheBytes: number;
  customBanksBytes: number;
  totalBytes: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;

      if (!db.objectStoreNames.contains(CATALOG_CACHE_STORE)) {
        db.createObjectStore(CATALOG_CACHE_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CUSTOM_BANKS_STORE)) {
        db.createObjectStore(CUSTOM_BANKS_STORE, { keyPath: 'id' });
      }

      // Migrate legacy v1 single custom SoundFont into multi-bank store
      if (tx && db.objectStoreNames.contains(LEGACY_STORE)) {
        try {
          const legacyStore = tx.objectStore(LEGACY_STORE);
          const getReq = legacyStore.get(LEGACY_KEY);
          getReq.onsuccess = () => {
            const legacy = getReq.result as
              | { name: string; size: number; updatedAt: number; data: ArrayBuffer }
              | undefined;
            if (legacy && legacy.data && legacy.data.byteLength > 1024) {
              const migrated: StoredCustomSoundFont = {
                id: 'custom-migrated',
                name: legacy.name,
                size: legacy.size || legacy.data.byteLength,
                updatedAt: legacy.updatedAt || Date.now(),
                data: legacy.data,
              };
              tx.objectStore(CUSTOM_BANKS_STORE).put(migrated);
              legacyStore.delete(LEGACY_KEY);
            }
          };
        } catch {
          // Ignore migration issues
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ---------- Server Catalog Cache ----------

export async function saveCatalogCache(
  id: string,
  name: string,
  fileName: string,
  data: ArrayBuffer
): Promise<boolean> {
  try {
    const db = await openDb();
    const record: StoredCatalogSoundFont = {
      id,
      name,
      fileName,
      size: data.byteLength,
      cachedAt: Date.now(),
      data,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CATALOG_CACHE_STORE, 'readwrite');
      tx.objectStore(CATALOG_CACHE_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch (err) {
    console.warn('[SoundFontStorage] 寫入音色庫快取失敗（可能超過瀏覽器儲存空間上限）:', err);
    return false;
  }
}

export async function loadCatalogCache(id: string): Promise<StoredCatalogSoundFont | null> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredCatalogSoundFont | null>((resolve, reject) => {
      const tx = db.transaction(CATALOG_CACHE_STORE, 'readonly');
      const req = tx.objectStore(CATALOG_CACHE_STORE).get(id);
      req.onsuccess = () => resolve((req.result as StoredCatalogSoundFont | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function listCatalogCacheMeta(): Promise<CatalogCacheMeta[]> {
  try {
    const db = await openDb();
    const list: CatalogCacheMeta[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CATALOG_CACHE_STORE, 'readonly');
      const req = tx.objectStore(CATALOG_CACHE_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const v = cursor.value as StoredCatalogSoundFont;
        list.push({
          id: v.id,
          name: v.name,
          fileName: v.fileName,
          size: v.size,
          cachedAt: v.cachedAt,
        });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list.sort((a, b) => b.cachedAt - a.cachedAt);
  } catch {
    return [];
  }
}

export async function deleteCatalogCache(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CATALOG_CACHE_STORE, 'readwrite');
      tx.objectStore(CATALOG_CACHE_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function clearAllCatalogCache(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CATALOG_CACHE_STORE, 'readwrite');
      tx.objectStore(CATALOG_CACHE_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

// ---------- User Custom SoundFonts (Multi-Bank) ----------

function generateCustomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `custom-${crypto.randomUUID()}`;
  }
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function saveCustomSoundFont(
  name: string,
  data: ArrayBuffer,
  explicitId?: string
): Promise<CustomSoundFontMeta> {
  const db = await openDb();
  const id = explicitId ?? generateCustomId();
  const record: StoredCustomSoundFont = {
    id,
    name,
    size: data.byteLength,
    updatedAt: Date.now(),
    data,
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CUSTOM_BANKS_STORE, 'readwrite');
    tx.objectStore(CUSTOM_BANKS_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return {
    id: record.id,
    name: record.name,
    size: record.size,
    updatedAt: record.updatedAt,
  };
}

export async function loadCustomSoundFont(id: string): Promise<StoredCustomSoundFont | null> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredCustomSoundFont | null>((resolve, reject) => {
      const tx = db.transaction(CUSTOM_BANKS_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_BANKS_STORE).get(id);
      req.onsuccess = () => resolve((req.result as StoredCustomSoundFont | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function listCustomSoundFontMeta(): Promise<CustomSoundFontMeta[]> {
  try {
    const db = await openDb();
    const list: CustomSoundFontMeta[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CUSTOM_BANKS_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_BANKS_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const v = cursor.value as StoredCustomSoundFont;
        list.push({
          id: v.id,
          name: v.name,
          size: v.size,
          updatedAt: v.updatedAt,
        });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function deleteCustomSoundFont(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CUSTOM_BANKS_STORE, 'readwrite');
      tx.objectStore(CUSTOM_BANKS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function getSoundFontStorageSummary(): Promise<SoundFontStorageSummary> {
  const [cachedCatalog, customBanks] = await Promise.all([
    listCatalogCacheMeta(),
    listCustomSoundFontMeta(),
  ]);
  const catalogCacheBytes = cachedCatalog.reduce((acc, item) => acc + item.size, 0);
  const customBanksBytes = customBanks.reduce((acc, item) => acc + item.size, 0);
  return {
    cachedCatalog,
    customBanks,
    catalogCacheBytes,
    customBanksBytes,
    totalBytes: catalogCacheBytes + customBanksBytes,
  };
}
