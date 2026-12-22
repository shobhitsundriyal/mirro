import { useEffect, useState } from 'react';
import { Layer, Stage } from 'react-konva';
import { APP_NAME } from '@mirro/shared';
import { HealthChip } from './HealthChip';
import { Sticky } from './Sticky';

function useWindowSize() {
  const [size, setSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));

  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return size;
}

export function App() {
  const { width, height } = useWindowSize();

  return (
    <>
      <Stage width={width} height={height}>
        <Layer>
          <Sticky x={120} y={120} text={`Welcome to ${APP_NAME}`} />
        </Layer>
      </Stage>
      <HealthChip />
    </>
  );
}
