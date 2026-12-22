// The layer of board objects. Memoized apart from the rest of the canvas, so that a peer's cursor,
// the marquee or a pan does not render any object.
import type { BoardObject } from '@mirro/shared';
import type Konva from 'konva';
import { memo, useLayoutEffect, type Ref } from 'react';
import { Layer } from 'react-konva';

import type { Palette } from './palette';
import { ConnectorNode, ObjectNode, type PointerHandlers, type Register } from './shapes';

interface ObjectsLayerProps {
  ref: Ref<Konva.Layer>;
  /** The objects to mount, back to front. */
  items: BoardObject[];
  paths: ReadonlyMap<string, number[]>;
  selected: ReadonlySet<string>;
  editingId: string | null;
  palette: Palette;
  draggable: boolean;
  showHandle: boolean;
  register: Register;
  /** Must keep its identity, or every node re-renders. */
  handlers: PointerHandlers;
  /** Called once the canvas nodes are in place, which is later than the DOM commit. */
  onCommit: () => void;
}

export const ObjectsLayer = memo(function ObjectsLayer({
  ref,
  items,
  paths,
  selected,
  editingId,
  palette,
  draggable,
  showHandle,
  register,
  handlers,
  onCommit,
}: ObjectsLayerProps) {
  useLayoutEffect(onCommit, [items, onCommit]);

  return (
    <Layer ref={ref}>
      {items.map((object) =>
        object.type === 'connector' ? (
          <ConnectorNode
            key={object.id}
            object={object}
            points={paths.get(object.id)!}
            selected={selected.has(object.id)}
            editing={editingId === object.id}
            palette={palette}
            register={register}
            onPointerDown={handlers.onPointerDown}
            onDoubleClick={handlers.onDoubleClick}
          />
        ) : (
          <ObjectNode
            key={object.id}
            object={object}
            selected={selected.has(object.id)}
            editing={editingId === object.id}
            palette={palette}
            showHandle={showHandle && object.type === 'frame'}
            draggable={draggable}
            register={register}
            {...handlers}
          />
        ),
      )}
    </Layer>
  );
});
