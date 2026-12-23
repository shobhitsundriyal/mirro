// The picture beside the sign-in form: large sticky notes joined by arrows, with cursors.
import { useId, type ReactNode } from 'react';

import { NOTE_COLORS } from './board-cover';

const INK = '#1d1c1a';
const [LIME, PINK, GREEN, ORANGE] = NOTE_COLORS;

const pen = {
  fill: 'none',
  stroke: INK,
  strokeWidth: 7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export function AuthArt() {
  const dots = useId();
  return (
    <svg
      viewBox="0 0 840 900"
      // Anchored to the top, so the short band on narrow screens shows the first notes.
      preserveAspectRatio="xMidYMin slice"
      role="img"
      aria-label="Large sticky notes joined by arrows, with teammates’ cursors moving between them"
    >
      <defs>
        <pattern id={dots} width="32" height="32" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="2" fill="var(--art-dot)" />
        </pattern>
      </defs>
      <rect width="840" height="900" fill="var(--art-bg)" />
      <rect width="840" height="900" fill={`url(#${dots})`} opacity="0.55" />

      <g fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M345 300C440 320 420 200 500 190M482 174L504 190L486 208" />
        <path d="M610 415C632 450 612 480 600 512M584 494L599 516L618 500" />
      </g>

      <Note at="translate(-40 70) rotate(-7)" size={370} color={LIME} fold="#96bd33">
        <Title x={66} y={82} size={44}>
          What if we
        </Title>
        <Title x={66} y={134} size={44}>
          start here?
        </Title>
        <path d="M72 170C130 160 200 176 268 164" {...pen} />
        <path
          d="M178 340C120 300 104 276 104 248C104 206 158 200 178 238C198 200 252 206 252 248C252 276 236 300 178 340Z"
          {...pen}
        />
      </Note>
      <Note at="translate(550 60) rotate(6)" size={330} color={PINK} fold="#d96a9f">
        <Title x={40} y={72} size={38}>
          Plan
        </Title>
        <path
          d="M44 116l12 12 22-26M44 176l12 12 22-26M102 116H250M102 176H214M102 236H238"
          {...pen}
        />
        <rect x="42" y="218" width="34" height="34" rx="6" {...pen} />
      </Note>
      <Note at="translate(330 560) rotate(-4)" size={400} color={GREEN} fold="#55b678">
        <Title x={48} y={80} size={44}>
          Then it grew
        </Title>
        <path d="M56 320V140M56 320H330" {...pen} />
        <path d="M80 290C140 280 150 230 200 226S260 170 310 130M278 128H312L308 162" {...pen} />
      </Note>
      <Note at="translate(-60 540) rotate(9)" size={300} color={ORANGE} fold="#dc7c37">
        <circle cx="170" cy="120" r="50" {...pen} />
        <path d="M150 176H190M156 198H184M170 38V18M96 66L80 52M244 66L260 52" {...pen} />
      </Note>

      <Cursor x={300} y={420} color="#e11d63" name="Maya" />
      <Cursor x={690} y={470} color="#7a3cf0" name="Dev" />
      <Cursor x={270} y={800} color="var(--art-cursor)" name="Ines" />
    </svg>
  );
}

function Note({
  at,
  size,
  color,
  fold,
  children,
}: {
  at: string;
  size: number;
  color: string;
  fold: string;
  children: ReactNode;
}) {
  const cut = size - 44;
  return (
    <g transform={at}>
      <path
        d={`M10 14H${size + 8}V${size - 24}L${size - 26} ${size + 16}H10Z`}
        fill="var(--art-shadow)"
      />
      <path d={`M0 0H${size}V${cut}L${cut} ${size}H0Z`} fill={color} />
      <path d={`M${size} ${cut}L${cut} ${size}L${size - 40} ${size - 40}Z`} fill={fold} />
      {children}
    </g>
  );
}

function Title({ x, y, size, children }: { x: number; y: number; size: number; children: string }) {
  return (
    <text x={x} y={y} fontSize={size} fontWeight="700" fill={INK}>
      {children}
    </text>
  );
}

function Cursor({ x, y, color, name }: { x: number; y: number; color: string; name: string }) {
  const width = name.length * 9.5 + 22;
  return (
    <g transform={`translate(${x} ${y}) scale(1.35)`}>
      <path
        d="M0 0L8 27L13.5 16.5L25 13Z"
        fill={color}
        stroke="#fff"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <rect x="20" y="24" width={width} height="28" rx="6" fill={color} />
      <text
        x={20 + width / 2}
        y="43"
        textAnchor="middle"
        fontSize="15"
        fontWeight="600"
        fill="#fff"
      >
        {name}
      </text>
    </g>
  );
}
