/**
 * Some WebView2 keyboards clear isComposing before the final Enter/Escape.
 * Keep the legacy 229 signal confined to this compatibility boundary.
 */
export function isCompositionKey(event: {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode?: number;
}): boolean {
  return event.isComposing || event.key === 'Process' || event.keyCode === 229;
}
