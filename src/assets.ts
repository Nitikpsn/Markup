export type StoredAsset = {
  id: string;
  blob: Blob;
  name: string;
  type: string;
  size: number;
  createdAt: number;
};

const DB_NAME = "markup-assets";
const DB_VERSION = 1;
const STORE_NAME = "assets";
const ALLOWED_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const urlCache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase> | null = null;

function createAssetId(): string {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) {
    return dbPromise;
  }

  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available in this browser."));
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("Could not open the image store."));
    };
  });

  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Image store request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Image store transaction failed."));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Image store transaction was aborted."));
  });
}

export function validateImageFile(file: File): string | null {
  if (!ALLOWED_TYPES.has(file.type)) {
    return "Use a PNG, JPEG, WebP, GIF, or AVIF image.";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return "That image is larger than 20 MB.";
  }
  return null;
}

export function isSupportedImageFile(file: File): boolean {
  return validateImageFile(file) === null;
}

export async function saveAsset(file: File): Promise<StoredAsset> {
  const problem = validateImageFile(file);
  if (problem) {
    throw new Error(problem);
  }

  const asset: StoredAsset = {
    id: createAssetId(),
    blob: file.slice(0, file.size, file.type),
    name: file.name || "image",
    type: file.type,
    size: file.size,
    createdAt: Date.now(),
  };

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, "readwrite");
  transaction.objectStore(STORE_NAME).put(asset);
  await transactionDone(transaction);
  return asset;
}

export async function getAsset(id: string): Promise<StoredAsset | undefined> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, "readonly");
  const request = transaction.objectStore(STORE_NAME).get(id) as IDBRequest<
    StoredAsset | undefined
  >;
  return requestResult(request);
}

export async function listAssetIds(): Promise<string[]> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, "readonly");
  const request = transaction.objectStore(STORE_NAME).getAllKeys();
  const keys = await requestResult(request);
  return keys.filter((key): key is string => typeof key === "string");
}

export async function deleteAssets(ids: Iterable<string>): Promise<void> {
  const list = Array.from(ids);
  if (list.length === 0) {
    return;
  }

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, "readwrite");
  const store = transaction.objectStore(STORE_NAME);
  for (const id of list) {
    store.delete(id);
    invalidateAssetUrl(id);
  }
  await transactionDone(transaction);
}

export async function resolveAssetUrl(id: string): Promise<string | null> {
  const cached = urlCache.get(id);
  if (cached) {
    return cached;
  }

  try {
    const asset = await getAsset(id);
    if (!asset) {
      return null;
    }
    const url = URL.createObjectURL(asset.blob);
    urlCache.set(id, url);
    return url;
  } catch (error) {
    console.warn("Markup: could not load a stored image.", error);
    return null;
  }
}

export function invalidateAssetUrl(id: string) {
  const url = urlCache.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(id);
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Could not read the image."));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the image."));
    reader.readAsDataURL(blob);
  });
}

export async function readAssetDataUrl(id: string): Promise<string | null> {
  try {
    const asset = await getAsset(id);
    if (!asset) {
      return null;
    }
    return await blobToDataUrl(asset.blob);
  } catch (error) {
    console.warn("Markup: could not export a stored image.", error);
    return null;
  }
}
