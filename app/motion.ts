/** Semantic, optional decoration. Application state never waits for an animation. */
const duration = { fast: 150, normal: 200, sheet: 240 } as const;
const active = new WeakMap<Element, Animation>();
export function motion(element: HTMLElement, frames: Keyframe[], token: keyof typeof duration = "normal") {
  const view = element.ownerDocument.defaultView;
  active.get(element)?.cancel();
  if (!view || !element.animate || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  // One animation per changing region, not per card. No forced layout or animation-frame loops.
  const animation = element.animate(frames, { duration: duration[token], easing: "cubic-bezier(.2,.7,.2,1)" });
  active.set(element, animation);
  return animation;
}
export function shiftIn(element: HTMLElement, offset = 6) {
  return motion(element, [{ opacity: .75, transform: `translate3d(${offset}px,0,0)` }, { opacity: 1, transform: "none" }]);
}
export function bumpCount(label: HTMLElement) {
  motion(label, [{ transform: "scale(1)" }, { transform: "scale(1.08)", offset: .4 }, { transform: "scale(1)" }], "fast");
}
const pages = new WeakMap<HTMLElement, { id: string; index: number }>();
export function pageChanged(container: HTMLElement, id: string, index: number) {
  const previous = pages.get(container);
  pages.set(container, { id, index });
  if (previous && (id !== previous.id || index !== previous.index)) shiftIn(container, id === previous.id && index < previous.index ? -6 : 6);
}

// Remember only short candidate keys, not data URLs, bytes, DOM nodes or result pages.
const seen = new WeakMap<Document, Set<string>>();
export function cardImage(image: HTMLImageElement, src: string, key: string) {
  const doc = image.ownerDocument;
  let keys = seen.get(doc);
  if (!keys) { keys = new Set(); seen.set(doc, keys); }
  const cached = keys.has(key);
  image.dataset.imageState = cached ? "cached" : "pending";
  function ready(immediate: boolean) {
    if (keys!.size >= 512 && !keys!.has(key)) keys!.delete(keys!.values().next().value!);
    keys!.add(key);
    image.dataset.imageState = immediate || cached ? "cached" : "ready";
  }
  image.addEventListener("load", () => { if (image.dataset.imageState !== "cached") ready(false); }, { once: true });
  image.src = src;
  if (image.complete && image.naturalWidth > 0) ready(true);
}

const feedback = new WeakMap<HTMLElement, number>();
export function clearFeedback(control: HTMLElement) {
  const timer = feedback.get(control);
  if (timer !== undefined) control.ownerDocument.defaultView?.clearTimeout(timer);
  feedback.delete(control); delete control.dataset.feedback;
}
export function actionFeedback(control: HTMLElement, kind: "saved" | "removed" | "copied" | "error", restore?: () => void) {
  const view = control.ownerDocument.defaultView;
  if (!view) return;
  clearFeedback(control);
  control.dataset.feedback = kind;
  const timer = view.setTimeout(() => {
    if (feedback.get(control) !== timer) return;
    clearFeedback(control); restore?.();
  }, 1100);
  feedback.set(control, timer);
}
