/**
 * LangGraph state schema for the design scoping agent.
 *
 * Uses `Annotation.Root()` to declare every field with last-write-wins
 * semantics.  Because the pipeline is sequential (INGEST → MATCH → VERIFY →
 * INTERACT|OUTPUT_CONTEXT|STUCK), each node fully replaces fields it touches.
 *
 * Import `ScopingStateType` in node files for the concrete TypeScript type.
 */
import { Annotation } from "@langchain/langgraph";
import type {
  AgentState,
  ComponentInfo,
  MatchedComponent,
  Resolution,
  StorybookMode,
  ScopedBuildSpec,
  InteractResult,
  StuckResult,
} from "../scoping-types.js";

// ── State schema ───────────────────────────────────────────────────────────────

export const ScopingState = Annotation.Root({
  // ── Tool inputs ─────────────────────────────────────────────────────────────
  /** Full Figma design URL (e.g. https://www.figma.com/design/ABC/Name?node-id=1-2) */
  figmaUrl: Annotation<string | undefined>(),
  /** Figma file key extracted from the URL or provided directly */
  figmaFileKey: Annotation<string | undefined>(),
  /** Figma node ID extracted from the URL or provided directly */
  figmaNodeId: Annotation<string | undefined>(),
  /** Target framework name (react, vue, svelte, angular, etc.) */
  framework: Annotation<string | undefined>(),
  /** Developer's resolution decision from the second call */
  resolution: Annotation<Resolution | undefined>(),
  /** Map of component name → stub file path (used with resolution: stubs) */
  customStubPaths: Annotation<Record<string, string>>(),

  // ── Agent tracking ───────────────────────────────────────────────────────────
  /** Current node the agent is executing */
  currentState: Annotation<AgentState>(),
  /** One-line reason for the current state (logged to stderr for debugging) */
  stateReason: Annotation<string>(),

  // ── INGEST results ───────────────────────────────────────────────────────────
  /** Raw response from Figma get_design_context (MCP response shape) */
  figmaDesign: Annotation<unknown>(),
  /** Raw response from Figma get_variable_defs (MCP response shape) */
  figmaTokensRaw: Annotation<unknown>(),
  /** Components extracted from the Figma design tree */
  requiredComponents: Annotation<ComponentInfo[]>(),
  /**
   * Base64-encoded PNG screenshot from Figma get_screenshot (if available).
   * Included in the MCP response as an image content item so Claude can
   * visually verify whether a Storybook component fits the Figma design.
   */
  figmaScreenshot: Annotation<string | null>(),
  /** All tool names the connected Figma MCP exposes (logged + used for feature detection) */
  availableFigmaTools: Annotation<string[]>(),

  // ── MATCH results ────────────────────────────────────────────────────────────
  /** Normalized PascalCase component names from the Storybook inventory */
  storybookInventory: Annotation<string[]>(),
  /** Which Storybook data source was used */
  storybookMode: Annotation<StorybookMode>(),
  /** Each required component after matching against Storybook */
  matchedComponents: Annotation<MatchedComponent[]>(),
  /**
   * Rich Storybook story metadata keyed by normalized component name.
   * Populated by the MATCH node from `get_all_stories_metadata`.
   * Used by OUTPUT_CONTEXT to provide real prop names and variants instead of guesses.
   */
  storybookStoryDetails: Annotation<Record<string, {
    rawTitle: string;
    keyProps: string[];
    propOptions: Record<string, string[]>;
    variants: string[];
  }>>(),

  // ── VERIFY results ───────────────────────────────────────────────────────────
  /** Count of components with status Missing */
  missingCount: Annotation<number>(),
  /** Count of components with status Partial */
  partialCount: Annotation<number>(),

  // ── Retry / loop guards ──────────────────────────────────────────────────────
  /** How many times INGEST has retried (max 1) */
  ingestRetries: Annotation<number>(),
  /** How many times MATCH has retried (max 1) */
  matchRetries: Annotation<number>(),
  /** How many full INGEST→MATCH→VERIFY passes have run (max 2) */
  fullPassCount: Annotation<number>(),

  // ── Final output ─────────────────────────────────────────────────────────────
  /** The final result returned to the MCP caller */
  finalResult: Annotation<ScopedBuildSpec | InteractResult | StuckResult | null>(),
});

/** Concrete TypeScript type of the scoping agent state */
export type ScopingStateType = typeof ScopingState.State;
