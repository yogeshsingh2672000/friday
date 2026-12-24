import { useEffect, useRef, type ReactNode } from 'react';
import { useFridayStore, type PopupName } from '../lib/state-store';

interface PopoverProps {
  name: PopupName;
  title: string;
  buttonTitle?: string;
  className?: string;
  button: ReactNode;
  children: ReactNode;
}

/** A small button with a pop-up; only one is open at a time. */
export function Popover({ name, title, buttonTitle = title, className = '', button, children }: PopoverProps) {
  const open = useFridayStore((s) => s.popup === name);
  const patch = useFridayStore((s) => s.patch);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) patch({ popup: null });
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [open, patch]);

  return (
    <div className={`popover ${className}`} ref={box}>
      <button
        type="button"
        className="icon-btn"
        aria-label={title}
        aria-expanded={open}
        title={buttonTitle}
        onClick={() => patch({ popup: open ? null : name })}
      >
        {button}
      </button>
      {open && (
        <div className="popover-box" role="dialog" aria-label={title}>
          <h2>{title}</h2>
          {children}
        </div>
      )}
    </div>
  );
}
