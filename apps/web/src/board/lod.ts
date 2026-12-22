// Low detail when zoomed far out, where text cannot be read anyway. It is switched on the Konva
// nodes themselves, so crossing the threshold re-renders nothing.
import type Konva from 'konva';

export const LOW_DETAIL_ZOOM = 0.25;

/** Node names: shown only with detail, shown only without, and shadowed only with. */
export const LOD = { full: 'lod-full', low: 'lod-low', shadow: 'lod-shadow' };

/** Sets one node for the current zoom. Also used as a ref, for nodes mounted later. */
export function applyDetail(node: Konva.Node | null): void {
  const stage = node?.getStage();
  if (!node || !stage) return;
  const full = stage.scaleX() >= LOW_DETAIL_ZOOM;
  if (node.hasName(LOD.full)) node.visible(full);
  else if (node.hasName(LOD.low)) node.visible(!full);
  else if (node.hasName(LOD.shadow)) (node as Konva.Shape).shadowEnabled(full);
}

export function applyDetailWithin(layer: Konva.Layer): void {
  for (const name of Object.values(LOD)) layer.find(`.${name}`).forEach(applyDetail);
}
