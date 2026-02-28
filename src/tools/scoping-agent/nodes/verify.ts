/**
 * VERIFY node — third node in the scoping pipeline.
 *
 * Pure computation node: no tool calls, no side effects.
 * Three possible outcomes:
 *
 *   1. STUCK (currentState = "STUCK"):
 *      requiredComponents is empty — the Figma response yielded no components.
 *      This means the node-id probably points to a raw frame or a library
 *      overview page with no component instances.  The stuck node will
 *      explain why and suggest a more specific target node.
 *
 *   2. OUTPUT_CONTEXT (missingCount + partialCount = 0):
 *      All components are available in Storybook.  Also triggered when a
 *      `resolution` param is set on the second call.
 *
 *   3. INTERACT (missingCount + partialCount > 0):
 *      Some components are missing or partial — ask the developer how to proceed.
 */
import type { ScopingStateType } from "../state.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:verify]";

/**
 * Build a STUCK reason message explaining why 0 components were found.
 *
 * @param nodeId  - The Figma node ID that was scoped
 * @param figmaUrl - The Figma URL that was used (if any)
 */
function buildZeroComponentsReason(
  nodeId: string | undefined,
  figmaUrl: string | undefined
): string {
  const nodeRef = nodeId ?? (figmaUrl ? "from URL" : "unknown");
  return (
    `Figma node "${nodeRef}" returned 0 scopable components. ` +
    `This usually means: (1) the node is a top-level page wrapper — ` +
    `try targeting a specific frame or component inside it, or ` +
    `(2) the design uses raw shapes/rectangles instead of Figma Component ` +
    `or Instance nodes — the scoper only reads COMPONENT, COMPONENT_SET, ` +
    `INSTANCE, and named FRAME nodes.`
  );
}

/**
 * Execute the VERIFY phase of the scoping pipeline.
 *
 * @param state - Current scoping agent state (read-only)
 * @returns Partial state update with new currentState, missingCount, partialCount
 */
export function verifyNode(
  state: ScopingStateType
): Partial<ScopingStateType> {
  const requiredComponents = state.requiredComponents ?? [];
  const matchedComponents  = state.matchedComponents  ?? [];

  // ── Case 1: Empty inventory — Figma returned no components ────────────────
  if (requiredComponents.length === 0) {
    const stateReason = buildZeroComponentsReason(state.figmaNodeId, state.figmaUrl);
    process.stderr.write(`${LOG_TAG} STUCK — ${stateReason}\n`);
    return {
      currentState: "STUCK",
      stateReason,
      missingCount: 0,
      partialCount: 0,
    };
  }

  // ── Case 2: Count missing / partial ───────────────────────────────────────
  const rawMissingCount = matchedComponents.filter(
    (c) => c.status === "Missing"
  ).length;

  const rawPartialCount = matchedComponents.filter(
    (c) => c.status === "Partial"
  ).length;

  // When the developer provided a resolution (second call), treat all gaps
  // as resolved so the router always proceeds to OUTPUT_CONTEXT.
  const effectiveMissingCount = state.resolution ? 0 : rawMissingCount;
  const effectivePartialCount = state.resolution ? 0 : rawPartialCount;

  const stateReason = state.resolution
    ? `Resolution "${state.resolution}" provided — ${requiredComponents.length} component(s) proceeding to OUTPUT_CONTEXT`
    : effectiveMissingCount + effectivePartialCount === 0
      ? `All ${matchedComponents.length} component(s) available in Storybook`
      : `${effectiveMissingCount} missing, ${effectivePartialCount} partial out of ${matchedComponents.length} — needs resolution`;

  process.stderr.write(`${LOG_TAG} ${stateReason}\n`);

  return {
    currentState: "VERIFY",
    stateReason,
    missingCount: effectiveMissingCount,
    partialCount: effectivePartialCount,
  };
}
