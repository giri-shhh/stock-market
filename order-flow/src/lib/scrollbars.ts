const HIDE_DELAY_MS = 600;
const scrollInputs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

export function installAutoHideScrollbars() {
  const timers = new Map<Element, number>();
  const lastInput = new WeakMap<EventTarget, number>();

  // Automatic positioning (such as centering the ATM strike) also fires scroll.
  // Only start showing a bar after input inside that scroller or its children.
  function onInput(event: Event) {
    for (const target of event.composedPath()) lastInput.set(target, event.timeStamp);
  }

  function onScroll(event: Event) {
    const scroller = event.target === document ? document.documentElement : event.target;
    if (!(scroller instanceof Element)) return;

    const timer = timers.get(scroller);
    if (timer === undefined) {
      const inputTime = lastInput.get(scroller);
      if (inputTime === undefined || event.timeStamp - inputTime > HIDE_DELAY_MS) return;
      scroller.setAttribute('data-scrolling', '');
    } else {
      window.clearTimeout(timer);
    }

    timers.set(scroller, window.setTimeout(() => {
      scroller.removeAttribute('data-scrolling');
      timers.delete(scroller);
    }, HIDE_DELAY_MS));
  }

  // Element scroll events don't bubble. Capture also covers newly opened menus.
  const options = { capture: true, passive: true };
  for (const type of scrollInputs) document.addEventListener(type, onInput, options);
  document.addEventListener('scroll', onScroll, options);
  return () => {
    for (const type of scrollInputs) document.removeEventListener(type, onInput, true);
    document.removeEventListener('scroll', onScroll, true);
    for (const [scroller, timer] of timers) {
      window.clearTimeout(timer);
      scroller.removeAttribute('data-scrolling');
    }
    timers.clear();
  };
}
