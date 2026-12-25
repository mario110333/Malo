import { useEffect, useState } from 'react';
import {
  prepareWorldSteps,
  finishWorld,
  layoutPairs,
  type World,
  type SceneDocument,
  type SceneLink,
} from './scene-model';

type Built = {
  nodes: SceneDocument[];
  edges: SceneLink[];
  partial: boolean;
  world: (previous?: World) => World;
  via: 'worker' | 'fallback';
};

// A small graph is cheaper to lay out inline. For a large graph the current
// scene stays interactive while a disposable worker computes the new layout.
export function useSceneWorld(
  nodes: SceneDocument[],
  edges: SceneLink[],
  partial: boolean,
  paused: boolean,
) {
  const [built, set] = useState<Built>();
  const large = nodes.length >= 1600 || edges.length >= 6500;
  const ready =
    built?.nodes === nodes &&
    built.edges === edges &&
    built.partial === partial;
  useEffect(() => {
    if (!large || paused || ready) return;
    let worker: Worker | undefined;
    let closed = false;
    let timer = 0;
    function release() {
      closed = true;
      window.clearTimeout(timer);
      worker?.terminate();
      worker = undefined;
    }
    // Let the indexed file list and the previous frame paint first.
    const steps = prepareWorldSteps(nodes, edges, partial);
    function advance() {
      if (closed) return;
      const until = performance.now() + 5;
      let step = steps.next();
      while (!step.done && performance.now() < until) step = steps.next();
      if (!step.done) {
        timer = window.setTimeout(advance, 0);
        return;
      }
      const graph = step.value;
      function finish(values?: Float64Array) {
        if (closed) return;
        release();
        set({
          nodes,
          edges,
          partial,
          world: (previous) => finishWorld(graph, previous, values),
          via: values ? 'worker' : 'fallback',
        });
      }
      try {
        const pairs = layoutPairs(graph.wires);
        worker = new Worker(
          new URL('./scene-layout.worker.ts', import.meta.url),
          { type: 'module' },
        );
        worker.onmessage = (event) => finish(event.data);
        worker.onerror = worker.onmessageerror = () => finish();
        timer = window.setTimeout(() => finish(), 8000);
        worker.postMessage({ count: graph.points.length, pairs }, [
          pairs.buffer,
        ]);
      } catch {
        finish();
      }
    }
    timer = window.setTimeout(advance, 0);
    return release;
  }, [large, paused, ready, nodes, edges, partial]);
  if (!large) return { via: 'inline' } as const;
  return ready ? built : ({ via: 'pending' } as const);
}
