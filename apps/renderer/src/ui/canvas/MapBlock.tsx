import { Component, lazy, Suspense, type ReactNode } from 'react';
import type { CanvasBlock } from '@friday/shared';
import type { Controller } from '../../lib/controller';
import { SimpleMap } from './SimpleMap';

export type MapData = Extract<CanvasBlock, { type: 'map' }>;

const Map3D = lazy(() => import('./Map3D'));

const has3D = (() => {
  try {
    return document.createElement('canvas').getContext('webgl2') !== null;
  } catch {
    return false;
  }
})();

class OrSimple extends Component<{ block: MapData; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <SimpleMap block={this.props.block} /> : this.props.children;
  }
}

export function MapBlock({ block, controller }: { block: MapData; controller: Controller | null }) {
  if (!has3D) return <SimpleMap block={block} />;
  return (
    <OrSimple block={block}>
      <Suspense fallback={<p className="empty">Unfolding the map…</p>}>
        <Map3D block={block} controller={controller} />
      </Suspense>
    </OrSimple>
  );
}
