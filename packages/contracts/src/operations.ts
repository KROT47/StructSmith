import { z } from "zod";
import { LayoutAlgorithmSchema, LayoutDirectionSchema } from "./enums";
import {
  CreateBoundarySchema,
  CreateElementSchema,
  CreateRecordSchema,
  CreateRelationshipSchema,
  CreateTourSchema,
  CreateViewSchema,
  IdSchema,
  LayoutEntrySchema,
  UpdateBoundarySchema,
  UpdateElementSchema,
  UpdateRecordSchema,
  UpdateRelationshipSchema,
  UpdateTourSchema,
  UpdateViewSchema,
  ValidationResultSchema,
  ViewRelationshipPatchSchema,
} from "./model";

/**
 * Batch operations are the preferred way for AI (MCP) and the UI to perform
 * multi-step changes atomically.
 *
 * Forward references: any id field may use `@<ref>` to point at an entity
 * created earlier in the same batch via the `ref` property.
 */

const ref = z
  .string()
  .min(1)
  .max(64)
  .optional()
  .describe("Local alias for this new entity; reference it later as `@alias`.");

export const CreateElementOpSchema = z.object({
  op: z.literal("createElement"),
  ref,
  data: CreateElementSchema,
});

export const UpdateElementOpSchema = z.object({
  op: z.literal("updateElement"),
  elementId: IdSchema,
  data: UpdateElementSchema,
});

export const DeleteElementOpSchema = z.object({
  op: z.literal("deleteElement"),
  elementId: IdSchema,
  /** Also delete descendants; otherwise children are re-parented to the grandparent. */
  cascade: z.boolean().default(true),
});

export const CreateBoundaryOpSchema = z.object({
  op: z.literal("createBoundary"),
  ref,
  data: CreateBoundarySchema,
});

export const UpdateBoundaryOpSchema = z.object({
  op: z.literal("updateBoundary"),
  boundaryId: IdSchema,
  data: UpdateBoundarySchema,
});

export const DeleteBoundaryOpSchema = z.object({
  op: z.literal("deleteBoundary"),
  boundaryId: IdSchema,
  cascade: z
    .boolean()
    .default(false)
    .describe(
      "Delete nested boundaries too; otherwise direct children are reparented to the deleted boundary's parent.",
    ),
});

export const SetBoundaryMembersOpSchema = z.object({
  op: z.literal("setBoundaryMembers"),
  boundaryId: IdSchema,
  elementIds: z.array(IdSchema).describe("Elements already present in the boundary's owning view."),
  mode: z
    .enum(["replace", "add", "remove"])
    .default("replace")
    .describe(
      "How to change membership. Adding or replacing moves claimed elements from another boundary in the same view and layer.",
    ),
});

export const CreateRelationshipOpSchema = z.object({
  op: z.literal("createRelationship"),
  ref,
  data: CreateRelationshipSchema,
});

export const UpdateRelationshipOpSchema = z.object({
  op: z.literal("updateRelationship"),
  relationshipId: IdSchema,
  data: UpdateRelationshipSchema,
});

export const DeleteRelationshipOpSchema = z.object({
  op: z.literal("deleteRelationship"),
  relationshipId: IdSchema,
});

export const CreateViewOpSchema = z.object({
  op: z.literal("createView"),
  ref,
  data: CreateViewSchema,
});

export const UpdateViewOpSchema = z.object({
  op: z.literal("updateView"),
  viewId: IdSchema,
  data: UpdateViewSchema,
});

export const DeleteViewOpSchema = z.object({
  op: z.literal("deleteView"),
  viewId: IdSchema,
});

export const ReorderViewsOpSchema = z.object({
  op: z.literal("reorderViews"),
  viewIds: z
    .array(IdSchema)
    .min(1)
    .describe("View ids in their new order. Views left out keep their order after these."),
});

export const SetViewElementsOpSchema = z.object({
  op: z.literal("setViewElements"),
  viewId: IdSchema,
  /** Element ids that should be present on the view. */
  elementIds: z.array(IdSchema),
  /** `replace` removes elements missing from the list, `add` only appends. */
  mode: z.enum(["replace", "add", "remove"]).default("add"),
});

export const SetViewRelationshipsOpSchema = z.object({
  op: z.literal("setViewRelationships"),
  viewId: IdSchema,
  relationships: z
    .array(ViewRelationshipPatchSchema)
    .describe("Per-view visibility, label position and manual bend-point patches."),
});

export const SetLayoutOpSchema = z.object({
  op: z.literal("setLayout"),
  viewId: IdSchema,
  entries: z
    .array(LayoutEntrySchema)
    .describe("Saved position, size, visibility, lock or stacking patches for view elements."),
});

export const AutoLayoutViewOpSchema = z.object({
  op: z.literal("autoLayoutView"),
  viewId: IdSchema,
  direction: LayoutDirectionSchema.default("LR").describe(
    "LR for left-to-right or TB for top-to-bottom; used by dagre.",
  ),
  algorithm: LayoutAlgorithmSchema.default("dagre").describe(
    "dagre (hierarchical and boundary-aware), force, radial, or grid.",
  ),
  rootElementId: IdSchema.optional().describe(
    "Optional center element for radial layout; ignored by other algorithms.",
  ),
});

export const ResetViewPresentationScopeSchema = z.enum(["arrows", "arrowsAndLocks", "all"]);
export type ResetViewPresentationScope = z.infer<typeof ResetViewPresentationScopeSchema>;

export const ResetViewPresentationOpSchema = z.object({
  op: z.literal("resetViewPresentation"),
  viewId: IdSchema,
  scope: ResetViewPresentationScopeSchema.describe(
    "arrows: clear attachment sides and points, bends and label placement of every relationship. arrowsAndLocks: the same, and unlock every element. all: also clear color, width, line style, arrowheads and legend label. Hidden flags and element locks (except for arrowsAndLocks) are kept.",
  ),
});

export const CreateTourOpSchema = z.object({
  op: z.literal("createTour"),
  ref,
  viewId: IdSchema,
  data: CreateTourSchema,
});

export const UpdateTourOpSchema = z.object({
  op: z.literal("updateTour"),
  viewId: IdSchema,
  tourId: IdSchema,
  data: UpdateTourSchema,
});

export const DeleteTourOpSchema = z.object({
  op: z.literal("deleteTour"),
  viewId: IdSchema,
  tourId: IdSchema,
});

export const CreateRecordOpSchema = z.object({
  op: z.literal("createRecord"),
  ref,
  data: CreateRecordSchema,
});

export const UpdateRecordOpSchema = z.object({
  op: z.literal("updateRecord"),
  recordId: IdSchema,
  data: UpdateRecordSchema,
});

export const DeleteRecordOpSchema = z.object({
  op: z.literal("deleteRecord"),
  recordId: IdSchema,
});

export const ArchitectureOperationSchema = z.discriminatedUnion("op", [
  CreateElementOpSchema,
  UpdateElementOpSchema,
  DeleteElementOpSchema,
  CreateBoundaryOpSchema,
  UpdateBoundaryOpSchema,
  DeleteBoundaryOpSchema,
  SetBoundaryMembersOpSchema,
  CreateRelationshipOpSchema,
  UpdateRelationshipOpSchema,
  DeleteRelationshipOpSchema,
  CreateViewOpSchema,
  UpdateViewOpSchema,
  DeleteViewOpSchema,
  ReorderViewsOpSchema,
  SetViewElementsOpSchema,
  SetViewRelationshipsOpSchema,
  SetLayoutOpSchema,
  AutoLayoutViewOpSchema,
  ResetViewPresentationOpSchema,
  CreateTourOpSchema,
  UpdateTourOpSchema,
  DeleteTourOpSchema,
  CreateRecordOpSchema,
  UpdateRecordOpSchema,
  DeleteRecordOpSchema,
]);
export type ArchitectureOperation = z.infer<typeof ArchitectureOperationSchema>;
export type ArchitectureOperationInput = z.input<typeof ArchitectureOperationSchema>;

export const ApplyOperationsRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative().optional(),
  label: z.string().max(200).optional(),
  operations: z.array(ArchitectureOperationSchema).min(1).max(500),
});
export type ApplyOperationsRequest = z.input<typeof ApplyOperationsRequestSchema>;

export const AppliedOperationSchema = z.object({
  op: z.string(),
  ref: z.string().optional(),
  id: z.string().optional(),
});

export const ApplyOperationsResultSchema = z.object({
  success: z.boolean(),
  previousRevision: z.number().int(),
  revision: z.number().int(),
  appliedOperations: z.array(AppliedOperationSchema),
  warnings: z.array(z.string()),
  snapshotId: z.string().nullable(),
});
export type ApplyOperationsResult = z.infer<typeof ApplyOperationsResultSchema>;

/** Result of applying a batch inside a transaction that is always rolled back. */
export const PreviewOperationsResultSchema = z.object({
  success: z.literal(true),
  baseRevision: z.number().int(),
  predictedRevision: z.number().int(),
  appliedOperations: z.array(AppliedOperationSchema),
  warnings: z.array(z.string()),
  validation: ValidationResultSchema,
  persisted: z.literal(false),
  note: z.string(),
});
export type PreviewOperationsResult = z.infer<typeof PreviewOperationsResultSchema>;
