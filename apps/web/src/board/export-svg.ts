// The board as an SVG file, drawn as shapes.tsx draws it at full detail. Pure: what needs a
// browser (measuring text, reading a colour) is passed in.
//
// Board text and colours are untrusted. Text is escaped, a colour gets into the file only through
// parseColor, and no other string from the board is written at all.
import type { BoardObject } from '@mirro/shared';

import type { Box } from './geometry';
import { penColor, type Palette } from './palette';
import {
  ARROW_HEAD,
  asLine,
  CORNER_RADIUS,
  FRAME_DASH,
  penStyle,
  shapeDrawers,
  STICKY,
  stickyFold,
  STROKE_WIDTH,
  type Draw,
  type PathContext,
} from './shape-paths';
import { stickyFill } from './sticky';
import { textLayout, TEXT_FONT, type TextLayout } from './text-layout';
import { visibleObjects } from './viewport';

export interface SvgTools {
  /** The text already wrapped, with each line's baseline from the top of the text box. */
  layoutText: (text: string, layout: TextLayout) => { text: string; y: number }[];
  /** A CSS colour as the canvas reads it, or null if it is not one. */
  canonicalColor: (value: string) => string | null;
}

export interface SvgBoard {
  objects: readonly BoardObject[];
  paths: ReadonlyMap<string, number[]>;
  bounds: Box;
  palette: Palette;
  background: string;
  tools: SvgTools;
}

const num = (value: number) =>
  Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : '0';

/** Whether XML 1.0 allows the character at all: one it does not makes the file unreadable. */
function allowed(code: number): boolean {
  if (code < 0x20) return code === 0x09 || code === 0x0a;
  if (code >= 0x7f && code <= 0x9f) return false;
  return !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff;
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

const escapeXml = (text: string) =>
  Array.from(text)
    .filter((char) => allowed(char.codePointAt(0)!))
    .join('')
    .replace(/[&<>"']/g, (char) => ENTITIES[char]!);

interface Color {
  hex: string;
  alpha: number;
}

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUMBER = String.raw`\s*(\d{1,3}(?:\.\d+)?|\.\d+)\s*`;
const RGB = new RegExp(`^rgba?\\(${NUMBER},${NUMBER},${NUMBER}(?:,${NUMBER})?\\)$`);

/** Strict: whatever this does not recognise never reaches the file. */
function parseColor(value: string): Color | null {
  const byte = (channel: number) =>
    Math.min(255, Math.round(channel)).toString(16).padStart(2, '0');
  const digits = HEX.exec(value)?.[1]?.toLowerCase();
  if (digits) {
    // Many viewers do not read a colour with its alpha in the hex, so the two are kept apart.
    const full = digits.length < 6 ? [...digits].map((digit) => digit + digit).join('') : digits;
    const alpha = full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1;
    return { hex: `#${full.slice(0, 6)}`, alpha };
  }
  const rgb = RGB.exec(value);
  if (!rgb) return null;
  const hex = `#${[rgb[1], rgb[2], rgb[3]].map((channel) => byte(Number(channel))).join('')}`;
  return { hex, alpha: rgb[4] === undefined ? 1 : Math.min(1, Number(rgb[4])) };
}

/** An element's attributes for one paint, `none` where there is no colour. */
type Paint = (kind: 'fill' | 'stroke', value: string | null, fallback?: string) => string;

const createPaint =
  (canonical: SvgTools['canonicalColor']): Paint =>
  (kind, value, fallback) => {
    const read = (text: string | null | undefined) => {
      if (!text) return null;
      const known = canonical(text);
      return known === null ? null : parseColor(known);
    };
    const color = value === null ? null : (read(value) ?? read(fallback));
    if (!color) return `${kind}="none"`;
    const opacity = color.alpha < 1 ? ` ${kind}-opacity="${num(color.alpha)}"` : '';
    return `${kind}="${color.hex}"${opacity}`;
  };

/**
 * A stand-in for the canvas context that writes SVG instead: each fill or stroke becomes a path,
 * and a clip a group that holds what follows until the matching restore.
 */
class PathRecorder implements PathContext<null> {
  private output: string[] = [];
  private path: string[] = [];
  /** Where the current subpath began, or null while the path is empty. */
  private start: [number, number] | null = null;
  /** Groups opened by clips since each save. */
  private depths: number[] = [0];

  constructor(
    private readonly fill: string,
    private readonly stroke: string,
    private readonly addClip: (d: string, rule: CanvasFillRule) => string,
  ) {}

  run(draw: Draw): string {
    draw(this, null);
    // A clip that was never restored still has to be closed.
    while (this.depths.length > 0) this.closeGroups();
    return this.output.join('');
  }

  beginPath() {
    this.path = [];
    this.start = null;
  }

  moveTo(x: number, y: number) {
    this.path.push(`M${num(x)} ${num(y)}`);
    this.start = [x, y];
  }

  lineTo(x: number, y: number) {
    if (!this.start) return this.moveTo(x, y);
    this.path.push(`L${num(x)} ${num(y)}`);
  }

  closePath() {
    if (this.start) this.path.push('Z');
  }

  rect(x: number, y: number, width: number, height: number) {
    this.moveTo(x, y);
    this.path.push(`h${num(width)}v${num(height)}h${num(-width)}Z`);
  }

  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    anticlockwise = false,
  ) {
    const turn = 2 * Math.PI;
    // How far round the arc goes, as the canvas reckons it.
    const span = anticlockwise ? startAngle - endAngle : endAngle - startAngle;
    const length = span >= turn ? turn : ((span % turn) + turn) % turn;
    const sweep = anticlockwise ? -length : length;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const at = (angle: number): [number, number] => {
      const x = rx * Math.cos(angle);
      const y = ry * Math.sin(angle);
      return [cx + x * cos - y * sin, cy + x * sin + y * cos];
    };
    // Joins an open path with a line, as the canvas does.
    this.lineTo(...at(startAngle));
    // Quarter turns at most: an SVG arc cannot be a whole circle, and near half a circle its
    // centre is lost to rounding.
    const steps = Math.ceil(length / (Math.PI / 2) - 1e-9);
    const degrees = num((rotation * 180) / Math.PI);
    for (let step = 1; step <= steps; step++) {
      const [x, y] = at(startAngle + (sweep * step) / steps);
      const direction = anticlockwise ? 0 : 1;
      this.path.push(`A${num(rx)} ${num(ry)} ${degrees} 0 ${direction} ${num(x)} ${num(y)}`);
    }
  }

  clip(rule: CanvasFillRule = 'nonzero') {
    const id = this.addClip(this.path.join(''), rule);
    this.output.push(`<g clip-path="url(#${id})">`);
    this.depths[this.depths.length - 1]!++;
  }

  save() {
    this.depths.push(0);
  }

  restore() {
    if (this.depths.length > 1) this.closeGroups();
  }

  fillStrokeShape() {
    this.paint(this.fill, this.stroke);
  }

  fillShape() {
    this.paint(this.fill, 'stroke="none"');
  }

  strokeShape() {
    this.paint('fill="none"', this.stroke);
  }

  private paint(fill: string, stroke: string) {
    const width = stroke === 'stroke="none"' ? '' : ` stroke-width="${STROKE_WIDTH}"`;
    this.output.push(`<path d="${this.path.join('')}" ${fill} ${stroke}${width}/>`);
  }

  private closeGroups() {
    this.output.push('</g>'.repeat(this.depths.pop()!));
  }
}

/** Konva's control points either side of a point of a smoothed line. */
function controlPoints(p: number[], n: number, tension: number) {
  const [x0, y0, x1, y1, x2, y2] = p.slice(n - 2, n + 4) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const d01 = Math.hypot(x1 - x0, y1 - y0);
  const d12 = Math.hypot(x2 - x1, y2 - y1);
  const sum = d01 + d12;
  if (sum === 0) return [x1, y1, x1, y1] as const;
  const fa = (tension * d01) / sum;
  const fb = (tension * d12) / sum;
  return [
    x1 - fa * (x2 - x0),
    y1 - fa * (y2 - y0),
    x1 + fb * (x2 - x0),
    y1 + fb * (y2 - y0),
  ] as const;
}

/** The path of an open Konva line: a quadratic at each end and cubics between, when smoothed. */
function linePath(points: number[], tension: number): string {
  const at = (...values: number[]) => values.map(num).join(' ');
  let d = `M${at(points[0]!, points[1]!)}`;
  if (tension === 0 || points.length <= 4) {
    for (let n = 2; n < points.length; n += 2) d += `L${at(points[n]!, points[n + 1]!)}`;
    return d;
  }
  const curve: number[] = [];
  for (let n = 2; n < points.length - 2; n += 2) {
    const [ax, ay, bx, by] = controlPoints(points, n, tension);
    curve.push(ax, ay, points[n]!, points[n + 1]!, bx, by);
  }
  d += `Q${at(...curve.slice(0, 4))}`;
  for (let n = 4; n < curve.length - 2; n += 6) d += `C${at(...curve.slice(n, n + 6))}`;
  return `${d}Q${at(...curve.slice(-2), ...points.slice(-2))}`;
}

/** The head of a connector, turned to the last segment that has a length. */
function arrowHead(points: number[]): string {
  const endX = points[points.length - 2]!;
  const endY = points[points.length - 1]!;
  let dx = 0;
  let dy = 0;
  for (let i = points.length - 2; !dx && !dy && i >= 0; i -= 2) {
    dx = endX - points[i]!;
    dy = endY - points[i + 1]!;
  }
  const angle = Math.atan2(dy, dx);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corner = (x: number, y: number) =>
    `${num(endX + x * cos - y * sin)} ${num(endY + x * sin + y * cos)}`;
  const { length, width } = ARROW_HEAD;
  return `M${num(endX)} ${num(endY)}L${corner(-length, width / 2)}L${corner(-length, -width / 2)}Z`;
}

export function boardToSvg({ objects, paths, bounds, palette, background, tools }: SvgBoard) {
  const paint = createPaint(tools.canonicalColor);
  const clips: string[] = [];
  const addClip = (d: string, rule: CanvasFillRule) => {
    const id = `clip${clips.length + 1}`;
    const clipRule = rule === 'evenodd' ? 'evenodd' : 'nonzero';
    clips.push(`<clipPath id="${id}"><path d="${d}" clip-rule="${clipRule}"/></clipPath>`);
    return id;
  };
  const record = (draw: Draw, fill: string, stroke: string) =>
    new PathRecorder(fill, stroke, addClip).run(draw);

  const words = (text: string, layout: TextLayout) => {
    if (!text) return '';
    const centred = layout.align === 'center';
    const x = num(layout.x + (centred ? layout.w / 2 : layout.padding));
    const spans = tools
      .layoutText(text, layout)
      .map(
        (line) => `<tspan x="${x}" y="${num(layout.y + line.y)}">${escapeXml(line.text)}</tspan>`,
      );
    const bold = layout.bold ? ' font-weight="bold"' : '';
    const anchor = centred ? ' text-anchor="middle"' : '';
    // Nothing between the spans: with the space preserved, it would be drawn.
    return (
      `<text xml:space="preserve" font-size="${num(layout.fontSize)}"${bold}${anchor} ` +
      `${paint('fill', layout.color, palette.ink)}>${spans.join('')}</text>`
    );
  };

  const rect = (w: number, h: number, radius: number, attributes: string) => {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    const corner = r ? ` rx="${num(r)}"` : '';
    return `<rect width="${num(w)}" height="${num(h)}"${corner} ${attributes}/>`;
  };

  const placed = (object: BoardObject, content: string) => {
    const turn = object.rotation ? ` rotate(${num(object.rotation)})` : '';
    return `<g transform="translate(${num(object.x)} ${num(object.y)})${turn}">${content}</g>`;
  };

  const sticky = (object: BoardObject) => {
    const { w, h } = object;
    const own = stickyFill({ fill: null, variant: object.variant });
    const fill = paint('fill', stickyFill(object), own);
    // The shadow is put on outside the rotation, as the canvas casts it down the screen. The
    // border casts none.
    const shadow = `<g filter="url(#sticky-shadow)">${placed(object, rect(w, h, STICKY.radius, fill))}</g>`;
    const border = object.stroke ? paint('stroke', object.stroke) : 'stroke="none"';
    const outline =
      border === 'stroke="none"'
        ? ''
        : rect(w, h, STICKY.radius, `fill="none" ${border} stroke-width="${STROKE_WIDTH}"`);
    const fold = record(stickyFold(w, h), paint('fill', STICKY.foldFill), 'stroke="none"');
    const layout = textLayout(object, palette)!;
    return shadow + placed(object, outline + fold + words(object.text, layout));
  };

  const body = (object: BoardObject): string => {
    const { w, h, variant, text } = object;
    const layout = textLayout(object, palette);
    const label = layout ? words(text, layout) : '';
    const fill = paint('fill', object.fill ?? palette.shapeFill, palette.shapeFill);
    const stroke = paint('stroke', object.stroke ?? palette.stroke, palette.stroke);
    const outline = `${fill} ${stroke} stroke-width="${STROKE_WIDTH}"`;

    switch (object.type) {
      case 'rect':
        if (
          variant === 'diamond' ||
          variant === 'parallelogram' ||
          variant === 'cylinder' ||
          variant === 'cloud' ||
          variant === 'server'
        ) {
          return record(shapeDrawers[variant](w, h), fill, stroke) + label;
        }
        return (
          rect(
            w,
            h,
            variant === 'rounded' ? CORNER_RADIUS.rounded : CORNER_RADIUS.default,
            outline,
          ) + label
        );

      case 'ellipse': {
        if (variant === 'actor') return record(shapeDrawers.actor(w, h), fill, stroke) + label;
        const round = Math.min(w, h) / 2;
        const rx = variant === 'circle' ? round : w / 2;
        const ry = variant === 'circle' ? round : h / 2;
        return (
          `<ellipse cx="${num(w / 2)}" cy="${num(h / 2)}" rx="${num(rx)}" ry="${num(ry)}" ` +
          `${outline}/>${label}`
        );
      }

      case 'frame': {
        const border = paint('stroke', palette.frameBorder);
        const dashed = `stroke-width="${STROKE_WIDTH}" stroke-dasharray="${FRAME_DASH.join(' ')}"`;
        return rect(w, h, 0, `fill="none" ${border} ${dashed}`) + label;
      }

      case 'draw': {
        const points = (object.points ?? []).map((value, i) => value * (i % 2 ? h : w));
        if (points.length === 0) return '';
        const color = penColor(object.stroke, palette);
        const style = penStyle(variant, color);
        const faded = style.opacity < 1 ? ` opacity="${num(style.opacity)}"` : '';
        return (
          `<path d="${linePath(asLine(points), style.tension)}" fill="none" ` +
          `${paint('stroke', color, palette.ink)} stroke-width="${style.strokeWidth}" ` +
          `stroke-linecap="${style.lineCap}" stroke-linejoin="${style.lineJoin}"${faded}/>`
        );
      }

      // Text is its label and nothing else; the other two are drawn apart.
      case 'text':
      case 'sticky':
      case 'connector':
        return label;
    }
  };

  const connector = (object: BoardObject, points: number[]) => {
    const stroke = `${paint('stroke', palette.stroke)} stroke-width="${STROKE_WIDTH}"`;
    return (
      `<path d="${linePath(points, 0)}" fill="none" ${stroke}/>` +
      `<path d="${arrowHead(points)}" ${paint('fill', palette.stroke)} ${stroke}/>` +
      words(object.text, textLayout(object, palette, points)!)
    );
  };

  const drawn = visibleObjects(objects, paths, bounds, new Set()).map((object) => {
    if (object.type === 'connector') return connector(object, paths.get(object.id)!);
    if (object.type === 'sticky') return sticky(object);
    return placed(object, body(object));
  });

  const area = `x="${num(bounds.x)}" y="${num(bounds.y)}" width="${num(bounds.w)}" height="${num(bounds.h)}"`;
  const shadow =
    // Wide enough for the blur around even a very small note.
    '<filter id="sticky-shadow" x="-100%" y="-100%" width="300%" height="300%" ' +
    'color-interpolation-filters="sRGB">' +
    `<feDropShadow dx="0" dy="${STICKY.shadowOffsetY}" stdDeviation="${STICKY.shadowBlur / 2}" ` +
    `flood-color="${STICKY.shadowColor}" flood-opacity="${STICKY.shadowOpacity}"/></filter>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(bounds.w)}" height="${num(bounds.h)}" ` +
    `viewBox="${num(bounds.x)} ${num(bounds.y)} ${num(bounds.w)} ${num(bounds.h)}" ` +
    // The canvas's own miter limit; SVG's is 4.
    `stroke-miterlimit="10" font-family="${TEXT_FONT}">` +
    `<defs>${shadow}${clips.join('')}</defs>` +
    `<rect ${area} ${paint('fill', background, '#ffffff')}/>` +
    drawn.join('') +
    '</svg>'
  );
}
