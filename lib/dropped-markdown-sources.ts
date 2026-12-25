type DropSourceBridge = {
  postMessageWithAdditionalObjects?: (message: string, files: File[]) => void;
  addEventListener: (name: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener: (name: 'message', listener: (event: MessageEvent) => void) => void;
};

/** Ask the desktop host about these exact File objects. Missing metadata leaves an ordinary imported copy. */
export async function droppedMarkdownSources(bridge: DropSourceBridge, files: File[], signal: AbortSignal) {
  const sources = new Map<File, string>();
  if (!bridge.postMessageWithAdditionalObjects || signal.aborted) return sources;
  const waitForChunk = (chunk: File[]) => new Promise<void>(resolve => {
    const id = crypto.randomUUID();
    const finish = () => {
      clearTimeout(timer);
      bridge.removeEventListener('message', receive);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const receive = ({data}: MessageEvent) => {
      if (data?.type !== 'dropped-markdown-sources' || data.requestId !== id) return;
      if (Array.isArray(data.paths) && data.paths.length === chunk.length) {
        chunk.forEach((file, index) => {
          const path: unknown = data.paths[index];
          if (typeof path === 'string' && path.length <= 32767 && /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(path) &&
            path.split(/[\\/]/).pop() === file.name) sources.set(file, path);
        });
      }
      finish();
    };
    const timer = setTimeout(finish, 3000);
    bridge.addEventListener('message', receive);
    signal.addEventListener('abort', finish, {once: true});
    try { bridge.postMessageWithAdditionalObjects?.('dropped-markdown-sources:' + id, chunk); }
    catch { finish(); }
  });
  const chunks: Promise<void>[] = [];
  for (let start = 0; start < files.length; start += 64) chunks.push(waitForChunk(files.slice(start,start+64)));
  await Promise.all(chunks);
  return sources;
}
