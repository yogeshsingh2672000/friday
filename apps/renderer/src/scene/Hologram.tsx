import { useEffect, useRef } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore, useMode, type Mode } from '../lib/state-store';
import { signals } from '../lib/signals';
import { HologramEngine } from './hologram-engine';

const ACTION: Record<Mode, string> = {
  offline: 'Friday is reconnecting',
  idle: 'Talk to Friday',
  error: 'Talk to Friday',
  listening: 'Send what you said',
  thinking: 'Stop Friday',
  working: 'Stop Friday',
  speaking: 'Stop Friday',
};

/** The hologram is also the biggest button on screen: click acts, drag spins. */
export function Hologram({ controller }: { controller: Controller | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<HologramEngine | null>(null);
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const mode = useMode();

  useEffect(() => {
    const canvas = canvasRef.current!;
    const engine = new HologramEngine(canvas);
    engineRef.current = engine;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotion = () => (engine.reducedMotion = motion.matches);
    onMotion();
    motion.addEventListener('change', onMotion);

    const skip = () => engine.skipAssembly();
    window.addEventListener('pointerdown', skip, { once: true });
    window.addEventListener('keydown', skip, { once: true });

    const observer = new ResizeObserver(([entry]) => {
      engine.resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(canvas);

    let last = performance.now();
    let skipped = 0;
    let raf = requestAnimationFrame(function loop(now) {
      if (!signals.mapMoving || ++skipped % 3 === 0) {
        engine.frame(now, now - last);
        last = now;
      }
      raf = requestAnimationFrame(loop);
    });

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      motion.removeEventListener('change', onMotion);
      window.removeEventListener('pointerdown', skip);
      window.removeEventListener('keydown', skip);
      engineRef.current = null;
    };
  }, []);

  const tools = useFridayStore((s) => s.tools);
  useEffect(() => {
    engineRef.current?.setMode(mode);
  }, [mode]);
  useEffect(() => {
    if (engineRef.current) engineRef.current.tools = tools;
  }, [tools]);

  const mood = useFridayStore((s) => s.scenePreset);
  useEffect(() => {
    if (engineRef.current) engineRef.current.mood = mood;
  }, [mood]);

  return (
    <button
      type="button"
      className="hologram"
      aria-label={ACTION[mode]}
      disabled={mode === 'offline' || !controller}
      onPointerDown={(e) => {
        press.current = { x: e.clientX, y: e.clientY, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        engineRef.current?.setPointer({ x: e.clientX - box.left, y: e.clientY - box.top });
        const p = press.current;
        if (!p) return;
        if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
        engineRef.current?.drag(e.clientX - p.x, e.clientY - p.y);
        press.current = { x: e.clientX, y: e.clientY, moved: true };
      }}
      onPointerLeave={() => engineRef.current?.setPointer(null)}
      onPointerCancel={() => (press.current = null)}
      onClick={() => {
        const dragged = press.current?.moved;
        press.current = null;
        if (!dragged) controller?.primaryAction();
      }}
    >
      <canvas ref={canvasRef} />
    </button>
  );
}
