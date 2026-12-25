import { renderDocument, renderTextPreview } from './markdown';

self.onmessage = (
  event: MessageEvent<{ id: number; source: string; assetRoot?: string; selectionMap?: boolean; plainText?: boolean }>,
) => {
  const { id, source, assetRoot, selectionMap } = event.data;
  try {
    const result = event.data.plainText ? renderTextPreview(source, !!selectionMap, true) : renderDocument(source, assetRoot, selectionMap, true);
    self.postMessage({ id, result });
  } catch {
    self.postMessage({ id, error: true });
  }
};
