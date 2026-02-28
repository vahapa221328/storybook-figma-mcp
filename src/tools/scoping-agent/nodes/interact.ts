/**
 * INTERACT node — terminal node for the first-call flow when components are missing.
 *
 * Builds an `InteractResult` JSON that:
 *   - Shows the full component inventory with status and estimates
 *   - Lists missing components with build specs (inferred from Figma data)
 *   - Lists partial components with gap descriptions
 *   - Asks the developer how to proceed
 *   - Provides `callAgainWith` instructions for the second call
 *
 * The developer reads this result and calls the tool again with
 * `resolution: 'build_in_library' | 'stubs' | 'reduce_scope'`.
 */
import type {
  InteractResult,
  ComponentInventoryRow,
  MissingComponentSpec,
  PartialComponentGap,
  ResolutionOption,
} from "../../scoping-types.js";
import { estimateComponent, getEstimateHours, sumEstimates } from "../estimator.js";
import type { MatchedComponent } from "../../scoping-types.js";
import type { ScopingStateType } from "../state.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:interact]";

/** Resolution options presented to the developer */
const RESOLUTION_OPTIONS: ResolutionOption[] = [
  {
    key: "build_in_library",
    label: "(a) Build in library",
    description: "Build missing components as proper Storybook stories before this feature.",
  },
  {
    key: "stubs",
    label: "(b) Use stubs",
    description: "Generate minimal stub implementations for missing components now, replace later.",
  },
  {
    key: "reduce_scope",
    label: "(c) Reduce scope",
    description: "Remove missing components from scope and build only what's available.",
  },
];

// ── Inventory row builders ─────────────────────────────────────────────────────

/**
 * Convert a matched component to a display row for the inventory table.
 *
 * @param component - Matched component with status
 * @param index     - 1-based row number
 * @returns ComponentInventoryRow ready for output
 */
function buildInventoryRow(
  component: MatchedComponent,
  index: number
): ComponentInventoryRow {
  const estimate = estimateComponent(component);
  const hours = getEstimateHours(estimate);

  const notes = component.status === "Available"
    ? component.storyPath
      ? `Storybook: ${component.storyPath}`
      : component.codeConnectRef
        ? `Code Connect: ${component.codeConnectRef}`
        : "Available in Storybook"
    : component.status === "Partial"
      ? `Partial match: ${component.storyPath ?? "see gaps below"}`
      : "Missing — build required";

  return {
    index,
    name: component.name,
    rawName: component.rawName,
    role: inferRole(component),
    status: component.status,
    estimate,
    estimateHours: hours.display,
    deps: [],
    notes,
  };
}

/**
 * Infer a human-readable role description for a component from its name and type.
 *
 * @param component - Matched component
 * @returns Short role description (e.g. "UI Component", "Layout Frame")
 */
function inferRole(component: MatchedComponent): string {
  const figmaType = component.figmaType ?? "";
  if (figmaType === "COMPONENT_SET") return "Component variant set";
  if (figmaType === "COMPONENT") return "Reusable component";
  if (figmaType === "INSTANCE") return "Component instance";
  if (figmaType === "FRAME") return "Layout frame";
  return "UI element";
}

// ── Missing component spec builders ───────────────────────────────────────────

/**
 * Build a `MissingComponentSpec` for a component that has no Storybook match.
 *
 * Props are inferred heuristically from the component name. The developer
 * should refine these after inspecting the Figma design.
 *
 * @param component - Missing matched component
 * @returns Spec with inferred purpose, props, and variants
 */
function buildMissingSpec(component: MatchedComponent): MissingComponentSpec {
  return {
    name: component.name,
    purpose: inferPurpose(component.name),
    props: inferProps(component.name),
    variants: inferVariants(component.name),
    figmaNodeRef: component.rawName,
    estimate: estimateComponent(component),
    deps: [],
  };
}

/**
 * Heuristically infer a purpose description from the component name.
 *
 * @param name - Normalized PascalCase component name
 */
function inferPurpose(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("button")) return "Interactive button that triggers an action";
  if (lower.includes("input") || lower.includes("field")) return "Text input field for user data entry";
  if (lower.includes("card")) return "Card container displaying grouped content";
  if (lower.includes("modal") || lower.includes("dialog")) return "Modal dialog overlay";
  if (lower.includes("table") || lower.includes("grid")) return "Tabular data display";
  if (lower.includes("header") || lower.includes("nav")) return "Navigation header";
  if (lower.includes("icon")) return "Icon component";
  if (lower.includes("badge") || lower.includes("tag")) return "Small status indicator";
  return `${name} component (inspect Figma design for details)`;
}

/**
 * Heuristically infer common props from the component name.
 *
 * @param name - Normalized PascalCase component name
 */
function inferProps(name: string): Record<string, string> {
  const lower = name.toLowerCase();
  if (lower.includes("button")) {
    return {
      label: "string — button text",
      variant: "'primary' | 'secondary' | 'ghost' — visual style",
      disabled: "boolean — disabled state",
      onClick: "() => void — click handler",
    };
  }
  if (lower.includes("input") || lower.includes("field")) {
    return {
      value: "string — current value",
      placeholder: "string — placeholder text",
      onChange: "(value: string) => void — change handler",
      error: "string | undefined — error message",
    };
  }
  if (lower.includes("card")) {
    return {
      title: "string — card heading",
      children: "ReactNode — card body content",
      className: "string | undefined — additional CSS classes",
    };
  }
  return {
    "...props": "Inspect Figma design for specific prop requirements",
  };
}

/**
 * Infer known variants from common component naming patterns.
 *
 * @param name - Normalized PascalCase component name
 */
function inferVariants(name: string): string[] {
  const lower = name.toLowerCase();
  if (lower.includes("button")) return ["primary", "secondary", "ghost", "destructive"];
  if (lower.includes("badge") || lower.includes("tag")) return ["default", "success", "warning", "error"];
  if (lower.includes("input")) return ["default", "error", "disabled"];
  return [];
}

// ── Partial gap builders ───────────────────────────────────────────────────────

/**
 * Build a gap description for a partially-matched component.
 *
 * @param component - Partial matched component
 * @returns PartialComponentGap with description and estimate
 */
function buildPartialGap(component: MatchedComponent): PartialComponentGap {
  return {
    name: component.name,
    gapDescription:
      `Storybook has "${component.storyPath ?? component.name}" but the Figma version ` +
      "may have additional variants, props, or states not yet in the current story. " +
      "Inspect the Figma node to identify specific gaps.",
    estimate: estimateComponent(component),
  };
}

// ── INTERACT node ──────────────────────────────────────────────────────────────

/**
 * Execute the INTERACT phase of the scoping pipeline.
 *
 * Builds the full `InteractResult` object and sets it as `finalResult`.
 *
 * @param state - Current scoping agent state
 * @returns Partial state update with finalResult set to an InteractResult
 */
export function interactNode(
  state: ScopingStateType
): Partial<ScopingStateType> {
  process.stderr.write(`${LOG_TAG} Building INTERACT result\n`);

  const matchedComponents = state.matchedComponents ?? [];
  const framework = state.framework ?? "react";

  // ── Build inventory table ──────────────────────────────────────────────────
  const inventory: ComponentInventoryRow[] = matchedComponents.map(
    (component, index) => buildInventoryRow(component, index + 1)
  );

  // ── Calculate total estimate ───────────────────────────────────────────────
  const allEstimates = matchedComponents.map(estimateComponent);
  const totalEstimateRange = sumEstimates(allEstimates);
  const totalEstimate = {
    minHours: totalEstimateRange.minHours,
    maxHours: totalEstimateRange.maxHours,
    display: totalEstimateRange.display,
  };

  // ── Build missing + partial specs ──────────────────────────────────────────
  const missingComponents: MissingComponentSpec[] = matchedComponents
    .filter((c) => c.status === "Missing")
    .map(buildMissingSpec);

  const partialComponents: PartialComponentGap[] = matchedComponents
    .filter((c) => c.status === "Partial")
    .map(buildPartialGap);

  const stateReason =
    `${missingComponents.length} missing, ${partialComponents.length} partial ` +
    `(${totalEstimate.display} estimated)`;

  // ── Build callAgainWith instructions ──────────────────────────────────────
  const callAgainWith = buildCallAgainInstructions(state, framework);

  const interactResult: InteractResult = {
    _schema: "storybook-figma-mcp/design-scope/v2",
    state: "INTERACT",
    stateReason,
    inventory,
    totalEstimate,
    missingComponents,
    partialComponents,
    question:
      "How do you want to proceed with the missing/partial components? " +
      "Choose a resolution and call `scope_design_components` again with the same params plus `resolution`.",
    resolutionOptions: RESOLUTION_OPTIONS,
    callAgainWith,
  };

  return {
    currentState: "INTERACT",
    stateReason,
    finalResult: interactResult,
  };
}

/**
 * Build human-readable instructions for the second call.
 *
 * @param state     - Current scoping agent state
 * @param framework - Target framework name
 * @returns Multi-line instruction string
 */
function buildCallAgainInstructions(
  state: ScopingStateType,
  framework: string
): string {
  const figmaParam = state.figmaUrl
    ? `figmaUrl: "${state.figmaUrl}"`
    : `figmaFileKey: "${state.figmaFileKey}", figmaNodeId: "${state.figmaNodeId}"`;

  return (
    `Call scope_design_components again with:\n` +
    `  ${figmaParam}\n` +
    `  framework: "${framework}"\n` +
    `  resolution: "build_in_library"  // or "stubs" or "reduce_scope"\n` +
    `\n` +
    `Optional for stubs:\n` +
    `  customStubPaths: { ComponentName: "./src/stubs/ComponentName.tsx" }`
  );
}
