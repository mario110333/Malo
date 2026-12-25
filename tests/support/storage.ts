import type { Page } from '@playwright/test';
import type { ReaderSnapshot } from '../../lib/reader-storage';

export async function readLibrary(page: Page) {
  return page.evaluate(
    () =>
      new Promise<ReaderSnapshot & { backup?: string }>((resolve, reject) => {
        const request = indexedDB.open('moonreader-library');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(
            ['documents', 'metadata', 'backups'],
            'readonly',
          );
          const docs = tx.objectStore('documents').getAll();
          const meta = tx.objectStore('metadata').get('state');
          const backup = tx.objectStore('backups').get('legacy-v1');
          tx.oncomplete = () => {
            db.close();
            const rows = new Map(docs.result.map((doc) => [doc.id, doc]));
            resolve({
              ...meta.result,
              imported: meta.result.documentOrder.map((id: string) =>
                rows.get(id),
              ),
              backup: backup.result?.raw,
            });
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}
