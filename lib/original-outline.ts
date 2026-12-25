export type OriginalOutlineEntry = {
  title: string;
  level: number;
  pageIndex: number | null;
};
export type OriginalOutline = {
  entries: OriginalOutlineEntry[];
  truncated: boolean;
};

/** PDF outline destinations are resolved by the open document, never inferred
 * from heading order, URL fragments or displayed page labels.
 */
export async function resolveOriginalOutline(
  input: unknown,
  pageCount: number,
  resolve: (destination: unknown) => Promise<number | null>,
  signal?: AbortSignal,
): Promise<OriginalOutline> {
  const result: OriginalOutline = { entries: [], truncated: false };
  let visited = 0;
  const visit = async (items: unknown, level: number): Promise<void> => {
    signal?.throwIfAborted();
    if (!Array.isArray(items)) return;
    for (const value of items) {
      signal?.throwIfAborted();
      if (++visited > 1000 || level > 16) {
        result.truncated = true;
        return;
      }
      if (!value || typeof value !== 'object') continue;
      const item = value as {
        title?: unknown;
        dest?: unknown;
        items?: unknown;
      };
      if (typeof item.title === 'string' && item.title.trim()) {
        const page = await resolve(item.dest);
        signal?.throwIfAborted();
        result.entries.push({
          title: item.title.trim().slice(0, 1000),
          level,
          pageIndex:
            Number.isSafeInteger(page) && page! >= 0 && page! < pageCount
              ? page
              : null,
        });
      }
      await visit(item.items, level + 1);
      if (visited > 1000) return;
    }
  };
  await visit(input, 0);
  return result;
}
