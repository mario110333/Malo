let queue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, { svg: string; ratio: number }>();

export function renderMermaid(source: string, dark: boolean) {
  const key = `${dark}:${source}`;
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  const job = queue.then(async () => {
    if (source.length > 30000 || /^\s*---/.test(source) || /%%\s*\{/.test(source)) throw new Error('diagram-limit');
    const { default: mermaid } = await import('mermaid');
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default',
      htmlLabels: false, maxTextSize: 30000, maxEdges: 300, suppressErrorRendering: true });
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1000px;pointer-events:none';
    host.setAttribute('aria-hidden', 'true'); document.body.append(host);
    try {
      const result = await mermaid.render('diagram-' + crypto.randomUUID(), source, host);
      const parsed = new DOMParser().parseFromString(result.svg, 'image/svg+xml');
      if (parsed.querySelector('parsererror')) throw new Error('invalid-svg');
      parsed.querySelectorAll('script,foreignObject,image').forEach(element => element.remove());
      parsed.querySelectorAll('a').forEach(element => element.replaceWith(...Array.from(element.childNodes)));
      for (const element of parsed.querySelectorAll('*')) for (const attribute of Array.from(element.attributes)) {
        if (/^on/i.test(attribute.name) || (/^(?:href|xlink:href)$/i.test(attribute.name) && !attribute.value.startsWith('#')))
          element.removeAttribute(attribute.name);
      }
      const box = parsed.documentElement.getAttribute('viewBox')?.split(/[ ,]+/).map(Number);
      const ratio = box && box[2] > 0 && box[3] > 0 ? box[2] / box[3] : 2;
      const value = { svg: new XMLSerializer().serializeToString(parsed.documentElement), ratio };
      cache.set(key, value);
      while (cache.size > 32 || [...cache.values()].reduce((bytes, item) => bytes + item.svg.length * 2, 0) > 4 * 1024 * 1024)
        cache.delete(cache.keys().next().value!);
      return value;
    } finally { host.remove(); }
  });
  queue = job.catch(() => undefined);
  return job;
}
