import { useMemo } from 'react';

import { boardCover, COVER_HEIGHT, COVER_WIDTH } from './board-cover';

export function BoardCover({ boardId }: { boardId: string }) {
  const { background, shapes, links } = useMemo(() => boardCover(boardId), [boardId]);
  return (
    <svg
      className="card-cover"
      aria-hidden="true"
      viewBox={`0 0 ${COVER_WIDTH} ${COVER_HEIGHT}`}
      preserveAspectRatio="xMidYMid slice"
      style={{ background: `var(--cover-${background})` }}
    >
      {links.map((link, i) => (
        <line key={i} {...link} stroke="var(--cover-line)" strokeWidth="2.5" />
      ))}
      {shapes.map(({ x, y, width, height, color }, i) =>
        color ? (
          <g key={i}>
            <rect x={x} y={y} width={width} height={height} fill={color} />
            <path
              d={`M${x + 9} ${y + 15}h34M${x + 9} ${y + 26}h24`}
              stroke="#1d1c1a"
              strokeWidth="3"
              opacity="0.65"
            />
          </g>
        ) : (
          <rect
            key={i}
            x={x}
            y={y}
            width={width}
            height={height}
            rx={height / 2}
            fill="var(--cover-shape)"
            stroke="var(--cover-line)"
            strokeWidth="2.5"
          />
        ),
      )}
    </svg>
  );
}
