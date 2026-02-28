/**
 * Rich types for the LangGraph-based design scoping agent.
 *
 * These types cover every state in the INGEST → MATCH → VERIFY →
 * INTERACT / OUTPUT_CONTEXT pipeline, plus the final result shapes
 * that the MCP tool returns to the caller.
 *
 * Framework-agnostic: works with React, Vue, Svelte, Angular, etc.
 */

// ── Agent state machine ────────────────────────────────────────────────────────

/** Every possible state the scoping agent can be in */
export type AgentState =
  | "INGEST"
  | "MATCH"
  | "VERIFY"
  | "INTERACT"
  | "OUTPUT_CONTEXT"
  | "STUCK";

/** Whether a Figma component was found in the Storybook library */
export type ComponentStatus = "Available" | "Missing" | "Partial";

/** T-shirt size estimate for component build effort */
export type ComponentEstimate = "S" | "M" | "L" | "XL";

/** Developer's resolution decision after an INTERACT prompt */
export type Resolution = "build_in_library" | "stubs" | "reduce_scope";

/** Which Storybook data source is in use */
export type StorybookMode = "external" | "builtin" | "none";

// ── Component info shapes ──────────────────────────────────────────────────────

/** A component extracted from the Figma design tree (pre-matching) */
export interface ComponentInfo {
  /** Normalized PascalCase name for matching — derived from mainComponent.name for INSTANCE nodes */
  name: string;
  /** Raw name from the Figma node (mainComponent.name for instances, node name for components) */
  rawName: string;
  /** Figma node type: COMPONENT, INSTANCE, COMPONENT_SET */
  figmaType?: string;
  /**
   * Figma componentProperties values from each INSTANCE of this component in the design.
   * Shows which specific variants and props the design actually uses.
   * e.g. ["variant=Primary", "size=Large", "variant=Secondary", "size=Small"]
   * Deduplicated when surfaced in output.
   */
  variantsUsed?: string[];
  /** How many times this component is placed in the Figma design */
  instanceCount?: number;
  /**
   * Variant property definitions from COMPONENT_SET nodes.
   * e.g. { "variant": ["Primary", "Secondary", "Ghost"], "size": ["Small", "Medium", "Large"] }
   */
  variantDefinitions?: Record<string, string[]>;
  /** Component description from the Figma library (if present) */
  description?: string;
}

/** A component after matching against the Storybook inventory */
export interface MatchedComponent extends ComponentInfo {
  /** Match result: Available = exact, Partial = fuzzy, Missing = not found */
  status: ComponentStatus;
  /** Storybook story path if status is Available or Partial */
  storyPath?: string;
  /** Code Connect mapping from Figma (if present) */
  codeConnectRef?: string;
}

// ── Inventory row (shared between INTERACT and OUTPUT_CONTEXT) ────────────────

/** One row in the component inventory table */
export interface ComponentInventoryRow {
  /** 1-based index for display */
  index: number;
  /** Normalized PascalCase component name */
  name: string;
  /** Original name from Figma */
  rawName: string;
  /** Role description inferred from the Figma node context */
  role: string;
  /** Whether the component exists in Storybook */
  status: ComponentStatus;
  /** Effort estimate */
  estimate: ComponentEstimate;
  /** Human-readable estimate range, e.g. "1-3h" */
  estimateHours: string;
  /** Other component names this depends on */
  deps: string[];
  /** Extra notes, e.g. "Storybook: Components/Button" */
  notes: string;
}

// ── Missing / partial component specs ─────────────────────────────────────────

/** Detailed build spec for a component that is missing from Storybook */
export interface MissingComponentSpec {
  /** PascalCase component name */
  name: string;
  /** What this component does in the design */
  purpose: string;
  /** Map of propName → type + description */
  props: Record<string, string>;
  /** Known variants (e.g. ['primary', 'secondary', 'disabled']) */
  variants: string[];
  /** Figma node reference for designers */
  figmaNodeRef?: string;
  /** Effort estimate */
  estimate: ComponentEstimate;
  /** Other components this depends on */
  deps: string[];
}

/** Gap description for a component that partially matches Storybook */
export interface PartialComponentGap {
  /** PascalCase component name */
  name: string;
  /** What the existing Storybook version is missing */
  gapDescription: string;
  /** How much work to close the gap */
  estimate: ComponentEstimate;
}

// ── Resolution options ─────────────────────────────────────────────────────────

/** One resolution option presented to the developer in the INTERACT response */
export interface ResolutionOption {
  /** The value to pass as the `resolution` param in the second call */
  key: Resolution;
  /** Short display label */
  label: string;
  /** One-sentence description of the trade-off */
  description: string;
}

// ── Estimate ranges ────────────────────────────────────────────────────────────

/** Min/max hour range for the total build */
export interface EstimateRange {
  /** Minimum hours */
  minHours: number;
  /** Maximum hours */
  maxHours: number;
  /** Human-readable, e.g. "8-18h" */
  display: string;
}

// ── Available component context ────────────────────────────────────────────────

/** Summary of an available Storybook component for use in OUTPUT_CONTEXT */
export interface AvailableComponentContext {
  /** Normalized PascalCase name */
  name: string;
  /** Storybook story path, e.g. "Components/Button" */
  storyPath: string;
  /** Key prop names from Storybook argTypes (real documented props) */
  keyProps: string[];
  /** Named story variants, e.g. ["Primary", "Secondary", "Ghost"] */
  variants: string[];
  /** How many times placed in the Figma design */
  instanceCount?: number;
  /** Which componentProperty variants the Figma design uses, e.g. ["variant=Primary", "size=Large"] */
  figmaVariantsUsed?: string[];
}

// ── Design token summary ───────────────────────────────────────────────────────

/** Brief summary of design tokens extracted from Figma variables */
export interface DesignTokenSummary {
  /** Named color tokens */
  colors: Array<{ name: string; value: string }>;
  /** Named spacing tokens */
  spacing: Array<{ name: string; value: string | number; unit?: string }>;
  /** Named typography tokens */
  typography: Array<{ name: string; value: string }>;
}

// ── Final result types ─────────────────────────────────────────────────────────

/**
 * Returned on the FIRST call when components are missing or partial.
 *
 * The developer should read the `question` field, pick a resolution,
 * and call the tool again with `resolution: 'build_in_library' | 'stubs' | 'reduce_scope'`.
 */
export interface InteractResult {
  _schema: "storybook-figma-mcp/design-scope/v2";
  state: "INTERACT";
  /** One-line explanation of why we're in INTERACT state */
  stateReason: string;
  /** Full component inventory table */
  inventory: ComponentInventoryRow[];
  /** Total estimated build effort */
  totalEstimate: EstimateRange;
  /** Components that don't exist in Storybook at all */
  missingComponents: MissingComponentSpec[];
  /** Components that exist but have gaps */
  partialComponents: PartialComponentGap[];
  /** The question to show the developer */
  question: string;
  /** Resolution options the developer can choose from */
  resolutionOptions: ResolutionOption[];
  /** Human-readable instructions for the second call */
  callAgainWith: string;
}

/**
 * Returned when all components are available, or when the developer
 * has provided a `resolution` param in the second call.
 *
 * Contains the full build spec and a ready-to-paste block for AI coding tools.
 */
export interface ScopedBuildSpec {
  _schema: "storybook-figma-mcp/design-scope/v2";
  state: "OUTPUT_CONTEXT";
  /** One-line explanation of the build state */
  stateReason: string;
  /** Full component inventory table */
  inventory: ComponentInventoryRow[];
  /** Total estimated build effort */
  totalEstimate: EstimateRange;
  /** Recommended build order (component names, leaf-first) */
  orderOfWork: string[];
  /** Full context for each available component */
  availableComponentsContext: AvailableComponentContext[];
  /** Design token summary from Figma variables */
  designTokens: DesignTokenSummary;
  /**
   * The full markdown block to paste into Cursor, Claude, or any LLM.
   * Contains component inventory, build order, tokens, and stubs.
   */
  copyBelowBlock: string;
  /** Warnings when using stub resolution (incomplete interfaces, etc.) */
  stubWarnings: string[];
  /** Target framework for the generated code */
  framework: string;
}

/** Returned when the agent cannot proceed due to an unrecoverable error */
export interface StuckResult {
  _schema: "storybook-figma-mcp/design-scope/v2";
  state: "STUCK";
  /** What caused the agent to get stuck */
  stateReason: string;
  /** What was attempted before getting stuck */
  attempted: string[];
  /** The specific issue that blocked progress */
  blockedOn: string;
  /** One concrete question to ask the developer to unblock */
  question: string;
}

// ── Legacy v1 types (kept for backwards compatibility) ────────────────────────

/** @deprecated Use MatchedComponent instead */
export interface ScopedComponent {
  name: string;
  rawName?: string;
  source: "figma" | "storybook";
  figmaType?: string;
  inLibrary: boolean;
}

/** @deprecated Use ScopedBuildSpec or InteractResult instead */
export interface DesignScopeResult {
  _schema: "storybook-figma-mcp/design-scope/v1";
  required: string[];
  existingInLibrary: string[];
  missingFromLibrary: string[];
  components: ScopedComponent[];
  summary: string;
  contextForAI?: unknown;
  sources: {
    figma: boolean;
    storybook: boolean;
    storybookMode?: "external" | "builtin" | "none";
  };
  framework?: string;
}
