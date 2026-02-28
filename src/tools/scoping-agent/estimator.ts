/**
 * Component effort estimator for the scoping agent.
 *
 * Assigns a T-shirt size (S / M / L / XL) and an hour range to each
 * matched component based on its status (Available / Partial / Missing)
 * and the complexity hints available from the Figma tree.
 *
 * These are heuristic estimates — actual effort will vary based on
 * the team's experience and the specific component requirements.
 */
import type {
  ComponentEstimate,
  ComponentStatus,
  MatchedComponent,
} from "../scoping-types.js";

// ── Estimate table ─────────────────────────────────────────────────────────────

/** Hour ranges for each T-shirt size */
const ESTIMATE_HOURS: Record<ComponentEstimate, { min: number; max: number; display: string }> = {
  S:  { min: 0,  max: 1,  display: "0-1h"   },
  M:  { min: 1,  max: 4,  display: "1-4h"   },
  L:  { min: 4,  max: 12, display: "4-12h"  },
  XL: { min: 12, max: 32, display: "12-32h" },
};

/** Figma node types that imply more complexity */
const COMPLEX_NODE_TYPES = new Set(["COMPONENT_SET", "FRAME"]);

/** Keywords in component names that suggest higher complexity */
const COMPLEX_NAME_PATTERNS = [
  /table/i,
  /grid/i,
  /form/i,
  /editor/i,
  /calendar/i,
  /chart/i,
  /dashboard/i,
  /modal/i,
  /drawer/i,
  /wizard/i,
];

/** Keywords in component names that suggest simple components */
const SIMPLE_NAME_PATTERNS = [
  /^icon/i,
  /^badge/i,
  /^tag/i,
  /^chip/i,
  /^avatar/i,
  /^divider/i,
  /^spinner/i,
  /^loader/i,
];

// ── Complexity detection ───────────────────────────────────────────────────────

/**
 * Return true if the component name or type hints at high complexity.
 *
 * @param component - Matched component to inspect
 */
function isComplexComponent(component: MatchedComponent): boolean {
  if (component.figmaType && COMPLEX_NODE_TYPES.has(component.figmaType)) {
    return true;
  }
  return COMPLEX_NAME_PATTERNS.some((pattern) => pattern.test(component.name));
}

/**
 * Return true if the component name hints at a simple, small component.
 *
 * @param component - Matched component to inspect
 */
function isSimpleComponent(component: MatchedComponent): boolean {
  return SIMPLE_NAME_PATTERNS.some((pattern) => pattern.test(component.name));
}

// ── Estimation logic ───────────────────────────────────────────────────────────

/**
 * Estimate the build effort for a single matched component.
 *
 * Rules by status:
 *   Available → S (0-1h, just import and configure)
 *   Partial, simple gap (variant) → M (1-4h)
 *   Partial, complex gap (new composition) → L (4-12h)
 *   Missing, simple (icon/badge/tag, ≤3 props) → M (1-4h)
 *   Missing, medium complexity → L (4-12h)
 *   Missing, complex (table/form/editor/dashboard) → XL (12-32h)
 *
 * @param component - The matched component to estimate
 * @returns T-shirt size estimate
 */
export function estimateComponent(component: MatchedComponent): ComponentEstimate {
  switch (component.status) {
    case "Available":
      return "S";

    case "Partial":
      return isComplexComponent(component) ? "L" : "M";

    case "Missing":
      if (isComplexComponent(component)) return "XL";
      if (isSimpleComponent(component)) return "M";
      return "L";
  }
}

/**
 * Get the hour range for a T-shirt size estimate.
 *
 * @param estimate - T-shirt size (S, M, L, or XL)
 * @returns Object with min hours, max hours, and display string
 */
export function getEstimateHours(
  estimate: ComponentEstimate
): { min: number; max: number; display: string } {
  return ESTIMATE_HOURS[estimate];
}

/**
 * Sum up the total estimate range across all components.
 *
 * @param estimates - Array of individual component estimates
 * @returns Combined min/max hours and display string
 */
export function sumEstimates(
  estimates: ComponentEstimate[]
): { minHours: number; maxHours: number; display: string } {
  let minHours = 0;
  let maxHours = 0;

  for (const estimate of estimates) {
    const range = ESTIMATE_HOURS[estimate];
    minHours += range.min;
    maxHours += range.max;
  }

  const display = minHours === maxHours
    ? `${minHours}h`
    : `${minHours}-${maxHours}h`;

  return { minHours, maxHours, display };
}
