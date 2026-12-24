// Makes the file of a board export and hands it to the browser. PNG and PDF are drawn by the
// canvas's own components on a second stage that is never shown, so the user's view, selection and
// stage are not touched.
import type { BoardObject } from '@mirro/shared';
import Konva from 'konva';
import { Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage } from 'react-konva';

import { getTheme } from '../theme';
import { jpegToPdf, pdfPageSize } from './export-pdf';
import {
  exportFileName,
  MIN_SCALE,
  PICTURE_AREAS,
  pictureScale,
  wholeBounds,
  type ExportFormat,
} from './export-size';
import { boardToSvg, type SvgTools } from './export-svg';
import { boxOf, type Box } from './geometry';
import { applyDetailWithin } from './lod';
import { ObjectsLayer } from './ObjectsLayer';
import { PALETTES, type Palette } from './palette';
import type { PointerHandlers } from './shapes';
import { labelTextAttrs } from './text-layout';
import { createPathCache, paintedContentBounds, visibleObjects } from './viewport';

/** Its message is fit to show to the user. */
export class ExportError extends Error {}

const JPEG_QUALITY = 0.95;
/** How long drawing may take before it is given up, so that the button never stays busy. */
const RENDER_LIMIT_MS = 30_000;
/** The download may still be reading the file for a while after the click. */
const REVOKE_AFTER_MS = 60_000;

const ignore = () => {};
const NO_HANDLERS: PointerHandlers = {
  onPointerDown: ignore,
  onDoubleClick: ignore,
  onDragStart: ignore,
  onDragMove: ignore,
  onDragEnd: ignore,
};
const NOTHING: ReadonlySet<string> = new Set();

interface Scene {
  /** Back to front, as the canvas mounts them. */
  items: BoardObject[];
  paths: ReadonlyMap<string, number[]>;
  bounds: Box;
  palette: Palette;
  background: string;
}

/** Konva's renderer only logs what it does not catch, so a failure is caught inside the stage. */
class Guard extends Component<{ onError: (error: unknown) => void; children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Draws the scene on a stage of its own and lends its layer to `take`. */
async function withLayer<T>(scene: Scene, take: (layer: Konva.Layer) => Promise<T>): Promise<T> {
  let layer: Konva.Layer | null = null;
  let fail: (error: unknown) => void = ignore;
  let timer: number | undefined;
  const root = createRoot(document.createElement('div'), {
    onUncaughtError: (error) => fail(error),
  });
  try {
    await new Promise<void>((resolve, reject) => {
      fail = reject;
      timer = window.setTimeout(() => reject(new Error('Drawing took too long')), RENDER_LIMIT_MS);
      root.render(
        // One pixel: the picture is taken from the layer, at its own size.
        <Stage width={1} height={1} listening={false}>
          <Guard onError={reject}>
            <ObjectsLayer
              ref={(node) => {
                layer = node;
              }}
              items={scene.items}
              paths={scene.paths}
              selected={NOTHING}
              editingId={null}
              palette={scene.palette}
              draggable={false}
              showHandle={false}
              register={ignore}
              handlers={NO_HANDLERS}
              onCommit={resolve}
            />
          </Guard>
        </Stage>,
      );
    });
    // Set by the ref, which TypeScript cannot see.
    const drawn = layer as Konva.Layer | null;
    if (!drawn) throw new Error('Nothing was drawn');
    // The stage is at full size, so this shows the text and shadows and hides their stand-ins.
    applyDetailWithin(drawn);
    return await take(drawn);
  } finally {
    window.clearTimeout(timer);
    root.unmount();
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** One try at a picture of this many pixels per board unit. Null if the browser cannot make it. */
async function picture(layer: Konva.Layer, scene: Scene, scale: number, type: string) {
  let canvas: HTMLCanvasElement | null = null;
  try {
    const { x, y, w, h } = scene.bounds;
    canvas = layer.toCanvas({ x, y, width: w, height: h, pixelRatio: scale });
    const context = canvas.getContext('2d');
    if (!context || !canvas.width || !canvas.height) return null;
    // Behind what is drawn, and over every pixel of the canvas.
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = scene.background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    // Past its limit a browser gives a blank canvas and no error.
    const corner = context.getImageData(canvas.width - 1, canvas.height - 1, 1, 1);
    if (corner.data[3] !== 255) return null;
    const blob = await toBlob(canvas, type, JPEG_QUALITY);
    return blob && { blob, width: canvas.width, height: canvas.height };
  } catch {
    return null;
  } finally {
    // Frees the memory now rather than whenever it is collected.
    if (canvas) canvas.width = 0;
  }
}

/** The sharpest picture this browser can make of the scene. */
function takePicture(scene: Scene, type: 'image/png' | 'image/jpeg') {
  return withLayer(scene, async (layer) => {
    for (const area of PICTURE_AREAS) {
      const scale = pictureScale(scene.bounds, area);
      if (scale < MIN_SCALE) {
        throw new ExportError(
          'This board is too spread out to save as a picture. Export it as SVG instead.',
        );
      }
      const made = await picture(layer, scene, scale, type);
      if (made) return { ...made, scale };
    }
    throw new ExportError('Your browser could not make a picture this large. Try SVG instead.');
  });
}

function createSvgTools(): SvgTools {
  const context = document.createElement('canvas').getContext('2d');
  return {
    layoutText(text, layout) {
      const node = new Konva.Text(labelTextAttrs(text, layout));
      try {
        // The baseline of each line, as Konva's Text draws it.
        const metrics = node.measureSize('M');
        const lineHeight = node.lineHeight() * node.fontSize();
        const free = layout.h - node.textArr.length * lineHeight - layout.padding * 2;
        const top = layout.padding + (layout.vertical === 'middle' ? free / 2 : 0);
        const first =
          top +
          (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2 +
          lineHeight / 2;
        return node.textArr.map((line, n) => ({ text: line.text, y: first + n * lineHeight }));
      } finally {
        node.destroy();
      }
    },
    canonicalColor(value) {
      if (!context) return null;
      // An unreadable colour leaves what was there, so two different starts tell it apart.
      const read = (before: string) => {
        context.fillStyle = before;
        context.fillStyle = value;
        return String(context.fillStyle);
      };
      const color = read('#000000');
      return color === read('#ffffff') ? color : null;
    },
  };
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

/** Lets the browser paint once. The timer is for a hidden tab, which gets no frames. */
const nextPaint = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => window.setTimeout(resolve, 0));
    window.setTimeout(resolve, 100);
  });

function buildScene(objects: readonly BoardObject[]): Scene {
  const boxes = new Map<string, Box>();
  for (const object of objects) {
    if (object.type !== 'connector') boxes.set(object.id, boxOf(object));
  }
  const paths = createPathCache()(objects, (id) => boxes.get(id));
  const painted = paintedContentBounds(objects, paths);
  if (!painted) throw new ExportError('This board is empty, so there is nothing to export.');
  const bounds = wholeBounds(painted);
  const style = getComputedStyle(document.documentElement);
  return {
    items: visibleObjects(objects, paths, bounds, NOTHING),
    paths,
    bounds,
    palette: PALETTES[getTheme()],
    background: style.getPropertyValue('--canvas-bg').trim() || '#ffffff',
  };
}

/** Downloads the board. `scale` is the picture's pixels per board unit; null for SVG. */
export async function exportBoard({
  objects,
  title,
  format,
}: {
  objects: readonly BoardObject[];
  title: string;
  format: ExportFormat;
}): Promise<{ scale: number | null }> {
  await nextPaint();
  const scene = buildScene(objects);
  const name = exportFileName(title, format);

  if (format === 'svg') {
    const svg = boardToSvg({ ...scene, objects: scene.items, tools: createSvgTools() });
    download(new Blob([svg], { type: 'image/svg+xml' }), name);
    return { scale: null };
  }
  if (format === 'png') {
    const { blob, scale } = await takePicture(scene, 'image/png');
    download(blob, name);
    return { scale };
  }
  const { blob, width, height, scale } = await takePicture(scene, 'image/jpeg');
  const page = pdfPageSize(scene.bounds.w, scene.bounds.h);
  const pdf = jpegToPdf({
    jpeg: new Uint8Array(await blob.arrayBuffer()),
    pixelWidth: width,
    pixelHeight: height,
    pageWidth: page.width,
    pageHeight: page.height,
  });
  download(new Blob([pdf], { type: 'application/pdf' }), name);
  return { scale };
}
