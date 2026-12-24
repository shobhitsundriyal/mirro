// The board templates, as data. Every item sits in a frame.
import type { Variant } from '@mirro/shared';

export interface TemplateItem {
  type: 'sticky' | 'rect' | 'text';
  variant: Variant;
  text: string;
  /** Relative to its frame. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TemplateFrame {
  title: string;
  /** Relative to the template. */
  x: number;
  y: number;
  w: number;
  h: number;
  items: TemplateItem[];
}

export interface Template {
  id: 'retro' | 'journey' | 'brainstorm';
  name: string;
  description: string;
  frames: TemplateFrame[];
}

// The size of a new note. Not read from ops.ts, which imports this file.
const NOTE = { w: 200, h: 160 };
const PAD = 24;
const GAP = 16;
/** Room for the grip to the left of a frame. */
const FRAME_GAP = 64;
/** Room for the title above a frame. */
const ROW_GAP = 56;

/** The room a row or column of `count` things takes, with the gaps between them. */
const span = (count: number, size: number) => count * size + (count - 1) * GAP;
/** Where the thing at `index` starts, inside a frame. */
const at = (index: number, size: number) => PAD + index * (size + GAP);
/** The size of a frame with room for this many notes. */
const room = (columns: number, rows: number) => ({
  w: span(columns, NOTE.w) + 2 * PAD,
  h: span(rows, NOTE.h) + 2 * PAD,
});

/** A note in the given cell of a frame's grid. */
const note = (variant: Variant, text: string, column = 0, row = 0): TemplateItem => ({
  type: 'sticky',
  variant,
  text,
  x: at(column, NOTE.w),
  y: at(row, NOTE.h),
  ...NOTE,
});

const RETRO_SIZE = room(2, 3);
const RETRO_COLUMNS: { title: string; variant: Variant; prompt: string }[] = [
  { title: 'Went well', variant: 'green', prompt: 'What should we keep doing?' },
  { title: 'To improve', variant: 'orange', prompt: 'What slowed us down?' },
  { title: 'Actions', variant: 'blue', prompt: 'Who does what, by when?' },
];
const RETRO: TemplateFrame[] = RETRO_COLUMNS.map(({ title, variant, prompt }, index) => ({
  title,
  x: index * (RETRO_SIZE.w + FRAME_GAP),
  y: 0,
  ...RETRO_SIZE,
  items: [note(variant, prompt)],
}));

const STAGES = ['Discover', 'Decide', 'Start', 'Use', 'Return'];
const LANES: { name: string; variant: Variant; prompt: string }[] = [
  { name: 'Doing', variant: 'blue', prompt: 'What does the user do here?' },
  { name: 'Thinking', variant: 'purple', prompt: 'What are they wondering?' },
  { name: 'Feeling', variant: 'pink', prompt: 'How do they feel?' },
  { name: 'Ideas', variant: 'lime', prompt: 'What could we do better?' },
];
const LANE_WIDTH = 120;
const HEADER_HEIGHT = 48;
const STAGE_LEFT = PAD + LANE_WIDTH + GAP;
const LANE_TOP = PAD + HEADER_HEIGHT + GAP;

const label = (text: string, x: number, y: number, w: number, h: number): TemplateItem => ({
  type: 'rect',
  variant: 'rounded',
  text,
  x,
  y,
  w,
  h,
});

const column = (index: number) => STAGE_LEFT + index * (NOTE.w + GAP);
const lane = (index: number) => LANE_TOP + index * (NOTE.h + GAP);

const JOURNEY: TemplateFrame = {
  title: 'User journey',
  x: 0,
  y: 0,
  w: STAGE_LEFT + span(STAGES.length, NOTE.w) + PAD,
  h: LANE_TOP + span(LANES.length, NOTE.h) + PAD,
  items: [
    ...STAGES.map((stage, index) => label(stage, column(index), PAD, NOTE.w, HEADER_HEIGHT)),
    ...LANES.flatMap(({ name, variant, prompt }, row) => [
      label(name, PAD, lane(row), LANE_WIDTH, NOTE.h),
      ...STAGES.map((_, index) => ({
        ...note(variant, index === 0 ? prompt : ''),
        x: column(index),
        y: lane(row),
      })),
    ]),
  ],
};

const IDEAS_SIZE = room(4, 3);
const BEST_SIZE = room(1, 3);
const FULL_WIDTH = IDEAS_SIZE.w + FRAME_GAP + BEST_SIZE.w;
const HEADING_HEIGHT = 45;
const QUESTION_HEIGHT = HEADING_HEIGHT + 2 * PAD;
const IDEAS_TOP = QUESTION_HEIGHT + ROW_GAP;

const BRAINSTORM: TemplateFrame[] = [
  {
    title: 'Question',
    x: 0,
    y: 0,
    w: FULL_WIDTH,
    h: QUESTION_HEIGHT,
    items: [
      {
        type: 'text',
        variant: 'heading',
        text: 'How might we …?',
        x: PAD,
        y: PAD,
        w: FULL_WIDTH - 2 * PAD,
        h: HEADING_HEIGHT,
      },
    ],
  },
  {
    title: 'Ideas',
    x: 0,
    y: IDEAS_TOP,
    ...IDEAS_SIZE,
    items: [
      'Write one idea per note',
      'Go for many ideas, even wild ones',
      'Build on what others wrote',
    ].map((text, index) => note('lime', text, index)),
  },
  {
    title: 'Best ideas',
    x: IDEAS_SIZE.w + FRAME_GAP,
    y: IDEAS_TOP,
    ...BEST_SIZE,
    items: [note('orange', 'Move the best three here')],
  },
];

export const TEMPLATES: Template[] = [
  { id: 'retro', name: 'Retro', description: 'Went well, To improve, Actions', frames: RETRO },
  {
    id: 'journey',
    name: 'User journey',
    description: 'Stages across, lanes down',
    frames: [JOURNEY],
  },
  {
    id: 'brainstorm',
    name: 'Brainstorm',
    description: 'A question, ideas, the best ones',
    frames: BRAINSTORM,
  },
];

/** The area a template's frames cover, from its top-left corner. */
export function templateSize({ frames }: Template): { w: number; h: number } {
  return {
    w: Math.max(...frames.map((frame) => frame.x + frame.w)),
    h: Math.max(...frames.map((frame) => frame.y + frame.h)),
  };
}
