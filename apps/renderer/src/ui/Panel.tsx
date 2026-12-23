import type { PointerEvent, ReactNode } from 'react';

/** Lets the glass edge light follow the pointer; styled through --mx / --my. */
export function trackLight(e: PointerEvent<HTMLElement>) {
  const box = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - box.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - box.top}px`);
}

interface PanelProps {
  title: string;
  className?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Panel({ title, className = '', actions, children }: PanelProps) {
  return (
    <section className={`glass panel ${className}`} aria-label={title} onPointerMove={trackLight}>
      <header>
        <h2>{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}
