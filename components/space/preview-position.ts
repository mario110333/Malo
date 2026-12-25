export type Anchor = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

// In the space viewport, leave the complete trigger accessible. On narrow
// screens prefer a scrollable card above or below it to covering the title.
export function previewPosition(
  w: number,
  h: number,
  width: number,
  box: Anchor,
) {
  const pad = 8,
    gap = 7;
  const right = box.right + gap,
    left = box.left - gap - width;
  const side = right + width <= w - pad ? right : left >= pad ? left : null;
  const above = box.top - gap - pad,
    below = h - pad - gap - box.bottom;
  const clamp = (x: number, limit: number) =>
    Math.max(pad, Math.min(x, limit - pad));
  const maxHeight = Math.max(
    0,
    Math.floor(side === null ? Math.max(above, below) : h - 2 * pad),
  );
  const middle = (box.left + box.right - width) / 2;
  return {
    left: clamp(side ?? middle, w - width),
    maxHeight,
    top(height: number) {
      const y =
        side !== null
          ? (box.top + box.bottom) / 2 - 28
          : below >= height || below >= above
            ? box.bottom + gap
            : box.top - gap - height;
      return clamp(y, h - height);
    },
  };
}

// Cross the short gap without switching to a different trigger on the way.
// This is a geometric check only. No invisible element can swallow a click.
export function betweenPreviewAndAnchor(
  a: Anchor,
  b: Anchor,
  x: number,
  y: number,
) {
  function between(
    lo: number,
    hi: number,
    l1: number,
    r1: number,
    l2: number,
    r2: number,
    u: number,
    v: number,
  ) {
    if (lo >= hi || u < lo || u > hi) return false;
    const t = (u - lo) / (hi - lo);
    return v >= (1 - t) * l1 + t * l2 - 4 && v <= (1 - t) * r1 + t * r2 + 4;
  }
  return (
    between(a.right, b.left, a.top, a.bottom, b.top, b.bottom, x, y) ||
    between(b.right, a.left, b.top, b.bottom, a.top, a.bottom, x, y) ||
    between(a.bottom, b.top, a.left, a.right, b.left, b.right, y, x) ||
    between(b.bottom, a.top, b.left, b.right, a.left, a.right, y, x)
  );
}
