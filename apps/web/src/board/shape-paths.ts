// Outlines, sizes and line styles that the canvas and the SVG export both draw from, so that the
// two cannot drift apart. No React and no Konva at run time.
import { MARKER_OPACITY } from './palette';

/** The calls of a canvas path that the outlines make. Konva's context has them all. */
export interface PathContext<S> {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    anticlockwise?: boolean,
  ): void;
  rect(x: number, y: number, width: number, height: number): void;
  closePath(): void;
  clip(fillRule?: CanvasFillRule): void;
  save(): void;
  restore(): void;
  fillStrokeShape(shape: S): void;
  fillShape(shape: S): void;
  strokeShape(shape: S): void;
}

export type Draw = <S>(ctx: PathContext<S>, shape: S) => void;

/** Line width of shape and frame borders and of connectors. */
export const STROKE_WIDTH = 2;
export const CORNER_RADIUS = { default: 2, rounded: 18 };
export const FRAME_DASH = [10, 6];
export const ARROW_HEAD = { length: 10, width: 9 };
export const STICKY = {
  radius: 4,
  fold: 22,
  foldFill: 'rgba(0, 0, 0, 0.08)',
  shadowColor: 'black',
  shadowBlur: 8,
  shadowOpacity: 0.2,
  shadowOffsetY: 3,
};

/** Line width per variant of a drawing. */
export const PEN_WIDTHS: Record<string, number> = { thin: 2, default: 4, thick: 8, marker: 18 };

/** How a stroke of this variant and colour is drawn: the finished object and the live preview. */
export function penStyle(variant: string, color: string) {
  const width = PEN_WIDTHS[variant] ?? PEN_WIDTHS.default!;
  return {
    stroke: color,
    strokeWidth: width,
    opacity: variant === 'marker' ? MARKER_OPACITY : 1,
    hitStrokeWidth: Math.max(14, width),
    lineCap: 'round' as const,
    lineJoin: 'round' as const,
    tension: 0.3,
  };
}

/** A zero-length line is not painted, so a dot is a very short one. */
export const asLine = (points: number[]) =>
  points.length === 2 ? [points[0]!, points[1]!, points[0]! + 0.01, points[1]!] : points;

/** The turned-up corner of a sticky note. */
export const stickyFold =
  (w: number, h: number): Draw =>
  (ctx, shape) => {
    ctx.beginPath();
    ctx.moveTo(w, h - STICKY.fold);
    ctx.lineTo(w, h);
    ctx.lineTo(w - STICKY.fold, h);
    ctx.closePath();
    ctx.fillStrokeShape(shape);
  };

function sceneShape(draw: Draw): Draw {
  return draw;
}

/** The lines of a diamond, a cylinder, a cloud and so on, in local coordinates. */
export const shapeDrawers = {
  diamond: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
    }),

  parallelogram: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.moveTo(w * 0.2, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w * 0.8, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
    }),

  cylinder: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const ry = Math.min(h * 0.12, w / 2);
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(0, h - ry);
      ctx.ellipse(w / 2, h - ry, w / 2, ry, 0, Math.PI, 0, true);
      ctx.lineTo(w, ry);
      // Only the back of the lid, which ends where the outline began.
      ctx.ellipse(w / 2, ry, w / 2, ry, 0, 0, Math.PI, true);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
      // The front rim of the top face.
      ctx.beginPath();
      ctx.ellipse(w / 2, ry, w / 2, ry, 0, 0, Math.PI, false);
      ctx.strokeShape(shape);
    }),

  cloud: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const bumps: [number, number, number][] = [
        [0.3, 0.6, 0.28],
        [0.55, 0.42, 0.32],
        [0.78, 0.6, 0.24],
        [0.52, 0.74, 0.26],
      ];
      const trace = ([cx, cy, r]: [number, number, number]) => {
        ctx.moveTo(w * (cx + r), h * cy);
        ctx.ellipse(w * cx, h * cy, w * r, h * r * 0.9, 0, 0, 2 * Math.PI, false);
      };
      // One fill for all, or a see-through colour would darken where the bumps overlap.
      ctx.beginPath();
      bumps.forEach(trace);
      ctx.fillShape(shape);
      bumps.forEach((bump) => {
        ctx.save();
        // Each line is hidden inside the other bumps, so that none crosses the label.
        for (const other of bumps) {
          if (other === bump) continue;
          ctx.beginPath();
          ctx.rect(-w - 2, -h - 2, 3 * w + 4, 3 * h + 4);
          trace(other);
          ctx.clip('evenodd');
        }
        ctx.beginPath();
        trace(bump);
        ctx.strokeShape(shape);
        ctx.restore();
      });
    }),

  server: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.fillStrokeShape(shape);
      ctx.beginPath();
      ctx.moveTo(0, h / 3);
      ctx.lineTo(w, h / 3);
      ctx.moveTo(0, (2 * h) / 3);
      ctx.lineTo(w, (2 * h) / 3);
      ctx.strokeShape(shape);
    }),

  actor: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const head = Math.min(w, h) * 0.18;
      ctx.beginPath();
      ctx.ellipse(w / 2, head, head, head, 0, 0, 2 * Math.PI, false);
      ctx.fillStrokeShape(shape);
      ctx.beginPath();
      ctx.moveTo(w / 2, 2 * head);
      ctx.lineTo(w / 2, h * 0.7);
      ctx.moveTo(w * 0.15, h * 0.38);
      ctx.lineTo(w * 0.85, h * 0.38);
      ctx.moveTo(w / 2, h * 0.7);
      ctx.lineTo(w * 0.22, h);
      ctx.moveTo(w / 2, h * 0.7);
      ctx.lineTo(w * 0.78, h);
      ctx.strokeShape(shape);
    }),
};
