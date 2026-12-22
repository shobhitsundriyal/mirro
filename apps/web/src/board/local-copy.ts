// The copy of a board that this browser keeps in IndexedDB.

/** Per user, so that a shared computer does not mix up two accounts. */
export const localCopyName = (userId: string, boardId: string) => `mirro:${userId}:${boardId}`;

export function deleteLocalCopy(name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    // A blocked delete finishes once the other connection closes. Do not wait for it.
    request.onblocked = () => resolve();
  });
}
