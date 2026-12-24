import { useId, type ReactNode, type Ref } from 'react';

export function Panel({ ref, title, icon, interactiveIcon = false, accessory, className = '', scrollable = false, busy, children }: {
  ref?: Ref<HTMLElement>;
  title: string;
  icon: ReactNode;
  interactiveIcon?: boolean;
  accessory?: ReactNode;
  className?: string;
  scrollable?: boolean;
  busy?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section ref={ref} className={`mp-panel ${className}`} aria-labelledby={id} aria-busy={busy || undefined}>
      <div className="mp-panel-head">
        <span className="mp-panel-icon" aria-hidden={interactiveIcon ? undefined : true}>{icon}</span>
        <h2 id={id}>{title}</h2>
        {accessory && <div className="mp-panel-accessory">{accessory}</div>}
      </div>
      {scrollable ? (
        <div className="mp-panel-scroll" role="group" aria-label={`${title} quotes`} tabIndex={0}>
          {children}
        </div>
      ) : children}
    </section>
  );
}

export function EmptyMessage({ children }: { children: ReactNode }) {
  return <p className="mp-empty">{children}</p>;
}

export function PanelFeedback({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <div className="mp-empty mp-panel-feedback">
    <span role="status">{children}</span>
    {retry && <button type="button" onClick={retry}>Retry</button>}
  </div>;
}
