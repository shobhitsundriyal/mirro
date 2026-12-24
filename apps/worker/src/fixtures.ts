// Board objects for the unit tests.
import { boardObjectSchema, type BoardObject } from '@mirro/shared';

export function object(id: string, fields: Partial<BoardObject> = {}): BoardObject {
  const result = boardObjectSchema.safeParse({
    id,
    type: 'sticky',
    variant: 'default',
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rotation: 0,
    fill: null,
    stroke: null,
    z: 'a0',
    text: id,
    parentId: null,
    from: null,
    to: null,
    createdBy: 'someone',
    createdAt: 0,
    ...fields,
  });
  if (!result.success) throw result.error;
  return result.data;
}
