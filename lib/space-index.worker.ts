import { packOutlines } from './space-outline-packet';
import {
  parseOutline,
  type OutlineInput,
  type OutlineResult,
} from './space-outline';

// Keep a batch bounded. A faulty document should not swallow its neighbours.
self.onmessage = ({ data }: MessageEvent<OutlineInput[]>) => {
  const reply = packOutlines(
    data.map((input): OutlineResult => {
      try {
        return { outline: parseOutline(input) };
      } catch {
        return { error: 'parse' };
      }
    }),
  );
  if (Array.isArray(reply)) self.postMessage(reply);
  else self.postMessage(reply, { transfer: [reply.slots.buffer] });
};
