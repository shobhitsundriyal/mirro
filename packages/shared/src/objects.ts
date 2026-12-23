import { z } from 'zod';

export const OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'frame',
  'connector',
  'draw',
] as const;

export const objectTypeSchema = z.enum(OBJECT_TYPES);
export type ObjectType = z.infer<typeof objectTypeSchema>;

export const OBJECT_VARIANTS = {
  // 'default' is yellow, kept for notes already on boards; seven colours in total.
  sticky: ['default', 'lime', 'pink', 'orange', 'green', 'blue', 'purple'],
  rect: ['default', 'rounded', 'diamond', 'cylinder', 'cloud', 'parallelogram', 'server'],
  ellipse: ['default', 'circle', 'actor'],
  text: ['default', 'heading', 'body'],
  frame: ['default'],
  connector: ['default', 'straight', 'elbow'],
  // A freehand stroke; the variant is its width.
  draw: ['default', 'thin', 'thick', 'marker'],
} as const satisfies Record<ObjectType, readonly string[]>;

export const variantSchema = z.enum([
  ...new Set(Object.values(OBJECT_VARIANTS).flatMap((variants): readonly string[] => variants)),
] as [VariantName, ...VariantName[]]);
type VariantName = (typeof OBJECT_VARIANTS)[ObjectType][number];
export type Variant = z.infer<typeof variantSchema>;

export function isVariantOf(type: ObjectType, variant: string): boolean {
  const variants: readonly string[] = OBJECT_VARIANTS[type];
  return variants.includes(variant);
}

export const anchorSchema = z.enum(['top', 'right', 'bottom', 'left', 'center']);
export type Anchor = z.infer<typeof anchorSchema>;

export const connectorEndSchema = z.object({
  objectId: z.string().min(1),
  anchor: anchorSchema,
});
export type ConnectorEnd = z.infer<typeof connectorEndSchema>;

/** Flat x,y pairs, each 0..1 of the object's w and h, so a resize only changes w and h. */
const pointsSchema = z.array(z.number().min(0).max(1)).max(4000);

// No `.default()` in here: these fields are reused for partial updates, where an
// injected default would overwrite a value the caller never sent.
const mutableFields = {
  variant: variantSchema,
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  rotation: z.number(),
  /** null means "use the variant's own colour". */
  fill: z.string().max(64).nullable(),
  stroke: z.string().max(64).nullable(),
  z: z.string().min(1),
  text: z.string(),
  parentId: z.string().min(1).nullable(),
  from: connectorEndSchema.nullable(),
  to: connectorEndSchema.nullable(),
};

export interface TypedFields {
  variant?: string | undefined;
  from?: ConnectorEnd | null | undefined;
  to?: ConnectorEnd | null | undefined;
  points?: number[] | undefined;
}

/** The rules that depend on an object's type. */
export function typeRuleIssues(type: ObjectType, fields: TypedFields) {
  const issues: { path: string[]; message: string }[] = [];
  if (fields.variant !== undefined && !isVariantOf(type, fields.variant)) {
    issues.push({ path: ['variant'], message: `Not a variant of ${type}` });
  }
  if (type !== 'connector') {
    for (const end of ['from', 'to'] as const) {
      if (fields[end]) issues.push({ path: [end], message: 'Only connectors have endpoints' });
    }
  }
  if (fields.points !== undefined) {
    if (type !== 'draw') issues.push({ path: ['points'], message: 'Only drawings have points' });
    else if (fields.points.length % 2 !== 0) {
      issues.push({ path: ['points'], message: 'Points come in x,y pairs' });
    }
  }
  return issues;
}

function checkTypeRules(value: TypedFields & { type: ObjectType }, ctx: z.RefinementCtx): void {
  for (const issue of typeRuleIssues(value.type, value)) {
    ctx.addIssue({ code: 'custom', ...issue });
  }
}

export const boardObjectSchema = z
  .object({
    id: z.string().min(1),
    type: objectTypeSchema,
    ...mutableFields,
    // Optional: objects stored before drawings existed have no such field.
    points: pointsSchema.optional(),
    createdBy: z.string().min(1),
    /** Epoch milliseconds. */
    createdAt: z.number().int().nonnegative(),
  })
  .superRefine(checkTypeRules);
export type BoardObject = z.infer<typeof boardObjectSchema>;

export const createObjectInputSchema = z
  .object({
    type: objectTypeSchema,
    x: mutableFields.x,
    y: mutableFields.y,
    w: mutableFields.w,
    h: mutableFields.h,
    text: mutableFields.text,
    variant: mutableFields.variant.optional(),
    rotation: mutableFields.rotation.optional(),
    fill: mutableFields.fill.optional(),
    stroke: mutableFields.stroke.optional(),
    z: mutableFields.z.optional(),
    parentId: mutableFields.parentId.optional(),
    from: mutableFields.from.optional(),
    to: mutableFields.to.optional(),
    // Not in the update schema: a stroke's shape never changes.
    points: pointsSchema.optional(),
  })
  .superRefine(checkTypeRules);
export type CreateObjectInput = z.infer<typeof createObjectInputSchema>;

/**
 * Strict, so an attempt to change `type`, `id`, `createdBy` or `createdAt` is rejected
 * rather than silently dropped. Type-dependent rules are checked by `updateObject`,
 * which knows the target's type.
 */
export const updateObjectInputSchema = z.strictObject(mutableFields).partial();
export type UpdateObjectInput = z.infer<typeof updateObjectInputSchema>;
