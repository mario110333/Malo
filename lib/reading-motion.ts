// Decorations never own the content, its selection or its saved position.
// The shell mounts one interruption listener, including during lazy loading.
const animations = new Set<Animation>();
const text = 'cubic-bezier(.2,.62,.23,1)';
let pointer = false;
let sequence = 0;

export function motionEnabled() {
  return !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function followMotion(animation: Animation) {
  animations.add(animation);
  const done = () => animations.delete(animation);
  animation.oncancel = animation.onfinish = done;
  return animation;
}

// A pointer landing on an animated sentence must hit the character seen
// at pointerdown. Keep that exact frame until selection/caret capture.
export function holdReadingFrame(event: PointerEvent): boolean {
  if (!animations.size || !(event.target instanceof Element) || !event.target.closest('.reader-scroll,.markdown-editor')) return false;
  pointer = true;
  sequence++;
  let held = false;
  for (const animation of animations) {
    if (!(animation.effect instanceof KeyframeEffect)) continue;
    if (animation.effect.target?.contains(event.target)) held = true;
  }
  if (held) for (const animation of animations) animation.pause();
  return held;
}

export function interruptMotion(event?: Event) {
  sequence++;
  pointer = event?.type === 'pointerdown';
  if (!animations.size) return;
  for (const animation of animations) animation.cancel();
  animations.clear();
}

export function pointerAction() {
  const ticket = sequence;
  return () => ticket === sequence && pointer && motionEnabled();
}

function appear(target: Element, id: string, from: number, x: number, y: number, duration: number) {
  const motion = target.animate(
    [{opacity:from, translate:x + 'px ' + y + 'px'}, {opacity:1, translate:'0px 0px'}],
    {id, duration, easing:text},
  );
  if (document.timeline.currentTime != null) motion.startTime = document.timeline.currentTime;
  return followMotion(motion);
}

export function showEditor(documentId: string, to: 'source' | 'visual') {
  if (!motionEnabled()) return;
  const selector = to === 'source' ? '.markdown-editor' : '.visual-editor';
  const target = document.querySelector(selector + '[data-link-document="' + CSS.escape(documentId) + '"]');
  if (!target?.isConnected) return;
  appear(target,'malo-source',.91,0,0,160);
  const gutter = target.querySelector('.cm-gutters');
  if (gutter) {
    const animation = gutter.animate([{'--malo-gutter':0},{'--malo-gutter':.48}],{
      id:'malo-gutter', duration:160, easing:'cubic-bezier(.23,1,.32,1)',
    });
    if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime;
    followMotion(animation);
  }
}

export function revealPreview(element: HTMLElement) {
  if (!pointer || !motionEnabled()) return;
  return appear(element,'malo-preview',.72,5,0,160);
}

export function chooseChapter(view: HTMLElement | null, jump: () => void) {
  if (!view || !pointer || !motionEnabled()) return jump();
  const top = view.scrollTop, active = pointerAction();
  jump();
  requestAnimationFrame(() => {
    if (!view.isConnected || !active()) return;
    const delta = view.scrollTop - top;
    if (Math.abs(delta) > 8) appear(view,'malo-chapter',.84,0,Math.max(-10,Math.min(10,delta)),165);
  });
}
