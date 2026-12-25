import { packedLayout } from './scene-layout';

self.onmessage = ({
  data,
}: MessageEvent<{ count: number; pairs: Uint32Array }>) => {
  const result = packedLayout(data.count, data.pairs);
  self.postMessage(result, { transfer: [result.buffer] });
};
