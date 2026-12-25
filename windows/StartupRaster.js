// Only the initial blank document can run this. Committing the reader cancels
// the timer automatically. Neither the navigation nor the native panel waits.
(remainingEntranceMs) => {
  const blank = () => location.href === 'about:blank' && document.body && !document.hidden;
  if (!blank()) return;

  setTimeout(() => {
    if (!blank()) return;

    // Exercise the cold WebView2 raster paths behind the native panel. A single
    // inert tile, no reader instance, network requests, user data or bridge.
    const tile = document.createElement('div');
    tile.inert = true;
    tile.setAttribute('aria-hidden', 'true');
    tile.style.cssText = `position:fixed;left:0;top:0;pointer-events:none;overflow:hidden;isolation:isolate;
      border-radius:8px;background:linear-gradient(135deg,#324 1%,#344 36%,#234 71%,#343 96%);width:280px;padding:8px`;

    // A local 8 x 8 RGBA stripe exercises both the grain and clipped bitmap.
    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGNgWLX73Zo//ztw0iNDAQCJLrBBtKezLwAAAABJRU5ErkJggg==';
    const stops = n => Array.from({length:n}, (_, i) =>
      `<stop offset="${i / (n - 1)}" stop-color="${i % 2 ? '#789' : '#abc'}"/>`).join('');

    // The first window uses rounded strokes, compound gradient fills, a
    // rotated image, and inset and blurred shadows on fractional coordinates.
    tile.innerHTML = `
      <div style="width:172px;height:3px;position:relative;z-index:1;background:#999;border-radius:2px;overflow:hidden">
        <span style="display:block;background:#456;width:100%;height:100%;transform:scaleX(.42);
          transform-origin:left center;transition:transform 570ms cubic-bezier(.2,.8,.2,1)"></span>
      </div>
      <div style="position:absolute;inset:0;z-index:-1;background:url(${pixel}) 0 0/46px;mix-blend-mode:screen;filter:contrast(.69);opacity:.05"></div>
      <svg viewBox="0 0 56 48" width="56" height="48" style="filter:drop-shadow(0 2px 3px #0a625422)">
        <defs>${[3, 4, 6].map(n =>
          `<linearGradient id="k${n}" x2=".8" y2="1">${stops(n)}</linearGradient>`).join('')}</defs>
      <g transform="rotate(36 23 20)">
        <path d="M4 6 C18 -4 34 17 33 30 S-4 38 4 6 Z M10 12 Q14 40 26 22 Q26 8 10 12Z" fill-rule="evenodd" fill="url(#k6)"/>
        <path d="M10 5 C16 2 25 4 26 11 S8 22 6 21Z M8 9 Q14 8 19 12 Q17 18 8 9Z" fill-rule="evenodd" fill="url(#k4)"/>
        <path d="M3 16 C22 28 28 8 36 24 Q14 22 2 39Z" opacity=".86" fill="url(#k3)"/></g>
      <path d="M21 4 Q30 1 46 10 Q36 19 31 16 C16 9 19 2 21 4Z" fill="url(#k4)"/>
      <path d="M12 39 Q20 30 24 33 T47 34 Q42 44 39 41Z" fill="url(#k3)"/></svg>
      <svg width="34" height="36" fill="none" stroke="#789" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><circle cx="10" cy="12" r="6"/>
        <path d="M1 2Q10 5 22 1L23 18H12C3 12 0 18 1 2Z"/></svg>
      <img width="42" src="${pixel}">
      <img width="56" style="clip-path:polygon(0 30%,30% 0,100% 100%);transform:rotate(-25deg)" src="${pixel}">
      <svg viewBox="0 0 32 32" width="22" height="22">
        <path d="M1 6 C1 12 10 10 17 7 L25 18 V24 H10Z" fill="currentColor"/></svg>
      <div style="padding:5px;border:1px solid #8883;background:#2775;box-shadow:0 2px 5px #0002,inset 0 0 0 1px #fff2;border-radius:10px">
        <div style="width:214px;height:45px;border-radius:14px;font:14px 'Segoe UI';background:#7899;box-shadow:1px 5px 19px #203a,0 0 0 1px #1555;transform:translateX(2.1px);overflow:hidden">Aa<b>abc</b><span style="opacity:.5">123</span></div></div>`;

    // Match the paper's large, soft shadows as well as the small icon shadows.
    const paper = document.createElement('div');
    paper.style.cssText = `position:absolute;left:22px;top:20px;width:218px;height:248px;border-radius:14px;overflow:clip;
      box-shadow:0 2px 6px #0000004a,0 7px 24px #00000066,0 16px 44px #00000012`;
    tile.append(paper);

    // Both narrow and wide clipped stacks occur in the Space entry. A solid
    // rectangle or a single gradient doesn't exercise this combination.
    const gradient = `radial-gradient(ellipse 46% 155% at 19% 125%,#749d9855,transparent),
      radial-gradient(ellipse 55% 127% at 2% 14%,#738aa255,transparent),
      radial-gradient(ellipse 53% 141% at 101% 155%,#c9a47153,transparent)`;
    for (const width of [50, 224, 160]) {
      const rect = document.createElement('div');
      rect.style.cssText = `isolation:isolate;overflow:hidden;position:relative;border-radius:13px;
        box-shadow:inset 0 0 0 1px #fff2,0 3px 13px #0002;background:linear-gradient(112deg,#344,#353 68%,#383);
        width:${width}px;height:53px`;
      rect.innerHTML = `<div style="position:absolute;inset:0;z-index:-1;background:${gradient}"></div>`;
      tile.append(rect);
    }

    document.body.append(tile);
    // Exercise the rounded progress clip during compositing. A static bar
    // misses this path. This lifetime belongs solely to the blank document.
    const bar = tile.querySelector('span');
    const expiry = setTimeout(() => tile.remove(), 650);
    const discard = () => {
      clearTimeout(expiry);
      tile.remove();
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      requestAnimationFrame(() => requestAnimationFrame(discard));
      return;
    }
    bar.addEventListener('transitionend', discard, {once:true});
    getComputedStyle(bar).transform;
    bar.style.transform = 'scaleX(.8)';
  }, remainingEntranceMs);
}
