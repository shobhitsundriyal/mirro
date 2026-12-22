import { Group, Rect, Text } from 'react-konva';

const WIDTH = 200;
const HEIGHT = 160;

interface StickyProps {
  x: number;
  y: number;
  text: string;
}

export function Sticky({ x, y, text }: StickyProps) {
  return (
    <Group x={x} y={y} draggable>
      <Rect
        width={WIDTH}
        height={HEIGHT}
        fill="#fde68a"
        cornerRadius={4}
        shadowColor="black"
        shadowBlur={8}
        shadowOpacity={0.2}
        shadowOffsetY={3}
      />
      <Text
        width={WIDTH}
        height={HEIGHT}
        padding={12}
        text={text}
        fontSize={20}
        fontFamily="sans-serif"
        fill="#1f2937"
      />
    </Group>
  );
}
