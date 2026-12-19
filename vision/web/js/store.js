// Saved problems live in this browser's IndexedDB, mirroring on-device SQLite in the app.
// Nothing is uploaded. Photos are kept as Blobs next to the record.

const DB_NAME = "commit-prototype";
const STORE = "projects";

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const saveProject = (record) => run("readwrite", (store) => store.put(record));
export const getProject = (id) => run("readonly", (store) => store.get(id));
export const deleteProject = (id) => run("readwrite", (store) => store.delete(id));
export async function listProjects() {
  const records = (await run("readonly", (store) => store.getAll())) || [];
  return records.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
