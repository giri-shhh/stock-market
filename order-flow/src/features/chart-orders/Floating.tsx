import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type Anchor = { x: number; y: number };
export function anchor(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  return { x: box.right, y: box.bottom };
}

export function Floating({ at, children, dismiss, label, tip }: {
  at: Anchor; children: ReactNode; dismiss?: () => void; label: string; tip?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    if (tip) node.open = true;
    else node.showModal();
    const place = () => {
      const { width, height } = node.getBoundingClientRect();
      node.style.left = Math.max(6, Math.min(innerWidth - width - 6, at.x - width)) + 'px';
      node.style.top = Math.max(6, at.y + height + 12 < innerHeight ? at.y + 6 : at.y - height - 30) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); node.close(); };
  }, [at.x, at.y, tip]);
  return createPortal(<dialog ref={ref} className="co-panel" data-tip={tip} aria-label={label}
    onKeyDown={event => event.stopPropagation()} onCancel={e => { e.preventDefault(); dismiss?.(); }}
    onClick={e => { e.stopPropagation(); if (e.target === ref.current) dismiss?.(); }}>
    <div>{children}</div>
  </dialog>, document.fullscreenElement ?? document.body);
}
