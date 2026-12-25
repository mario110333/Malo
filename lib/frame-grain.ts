// Original 389 CSS px film tile. Neighbours wrap across the seam and all
// three channels share a luminance value. Render once per effective scale.
export function frameGrain(dpr: number) {
  const n = Math.round(389 * dpr), count = n * n;
  const luminance = new Uint8ClampedArray(count), noise = new Float32Array(count);
  let seed = 11697;
  const sample = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) noise[i] = (sample() + sample() + sample() + sample() - 2) * 1.732;
  for (let i = 0; i < count; i++) {
    const u = i % n, row = i - u;
    const around = (radius: number) => (
      noise[row + (u + n - radius) % n] + noise[row + (u + radius) % n] +
      noise[(i + count - n * radius) % count] + noise[(i + n * radius) % count]
    ) * .5;
    const value = 128 + 52 * noise[i] + (13 + 4 * dpr) * around(1) + 6 * around(2) + (sample() - .5) * 16;
    luminance[i] = value;
  }
  return {n,luminance};
}
