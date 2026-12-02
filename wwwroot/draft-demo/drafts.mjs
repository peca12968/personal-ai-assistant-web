const databaseName = "assistant-draft-demo";
const storeName = "drafts";

export function openDrafts(database = indexedDB) {
  return new Promise((resolve, reject) => {
    const request = database.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "session" });
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("草稿資料庫正在其他分頁更新。"));
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => connection.close();
      resolve(connection);
    };
  });
}

function accessDraft(database, session, change) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, change ? "readwrite" : "readonly");
    const drafts = transaction.objectStore(storeName);
    const request = drafts.get(session);
    let result;
    request.onsuccess = () => {
      const current = request.result ?? { session, revision: 0, content: "" };
      if (!change) {
        result = current;
      } else if (current.revision !== change.revision) {
        result = { conflict: true, draft: current };
      } else if (current.revision === Number.MAX_SAFE_INTEGER) {
        result = { limit: true };
      } else {
        const next = { session, revision: current.revision + 1, content: change.content };
        drafts.put(next);
        result = { draft: next };
      }
    };
    transaction.onabort = () => reject(transaction.error ?? new Error("草稿交易中斷。"));
    transaction.oncomplete = () => resolve(result);
  });
}

export function readDraft(database, session) {
  return accessDraft(database, session);
}

export async function writeDraft(database, session, revision, content) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("草稿版本無效。");
  if (typeof content !== "string" || Array.from(content).length > 64000) throw new Error("草稿最多 64,000 字。");
  const result = await accessDraft(database, session, { revision, content });
  if (result.limit) throw new Error("草稿版本已達上限，未保存。");
  return result;
}
