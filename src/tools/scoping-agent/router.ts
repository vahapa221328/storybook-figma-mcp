/**
 * Conditional edge routing functions for the scoping agent state graph.
 *
 * Each function inspects the current state and returns the name of the
 * next node to route to.  The return values must match the keys in the
 * `addConditionalEdges` mapping object in `graph.ts`.
 *
 * Routing logic:
 *   After INGEST: → "match" normally, → "stuck" on failure
 *   After MATCH:  → "verify" normally, → "stuck" on failure
 *   After VERIFY: → "output_context" if no gaps or resolution provided,
 *                 → "interact" if gaps remain and no resolution
 */
import type { ScopingStateType } from "./state.js";

// ── Route after INGEST ─────────────────────────────────────────────────────────

/**
 * Route after the INGEST node completes.
 *
 * @param state - Current scoping agent state
 * @returns "match" to continue, "stuck" if INGEST failed
 */
export function routeAfterIngest(
  state: ScopingStateType
): "match" | "stuck" {
  if (state.currentState === "STUCK") {
    process.stderr.write("[scoping-agent:router] INGEST → STUCK\n");
    return "stuck";
  }
  process.stderr.write("[scoping-agent:router] INGEST → MATCH\n");
  return "match";
}

// ── Route after MATCH ──────────────────────────────────────────────────────────

/**
 * Route after the MATCH node completes.
 *
 * @param state - Current scoping agent state
 * @returns "verify" to continue, "stuck" if MATCH failed
 */
export function routeAfterMatch(
  state: ScopingStateType
): "verify" | "stuck" {
  if (state.currentState === "STUCK") {
    process.stderr.write("[scoping-agent:router] MATCH → STUCK\n");
    return "stuck";
  }
  process.stderr.write("[scoping-agent:router] MATCH → VERIFY\n");
  return "verify";
}

// ── Route after VERIFY ─────────────────────────────────────────────────────────

/**
 * Route after the VERIFY node completes.
 *
 * Routes to STUCK when:
 *   - VERIFY detected 0 required components (Figma returned nothing usable)
 *
 * Routes to OUTPUT_CONTEXT when:
 *   - All components are available (missingCount + partialCount === 0), OR
 *   - The developer provided a `resolution` param (handled in verifyNode by
 *     setting counts to zero)
 *
 * Routes to INTERACT otherwise (there are unresolved gaps).
 *
 * @param state - Current scoping agent state
 * @returns "output_context", "interact", or "stuck"
 */
export function routeAfterVerify(
  state: ScopingStateType
): "output_context" | "interact" | "stuck" {
  if (state.currentState === "STUCK") {
    process.stderr.write("[scoping-agent:router] VERIFY → STUCK\n");
    return "stuck";
  }

  const missingCount = state.missingCount ?? 0;
  const partialCount = state.partialCount ?? 0;

  const isFullyResolved = missingCount + partialCount === 0;

  if (isFullyResolved) {
    process.stderr.write("[scoping-agent:router] VERIFY → OUTPUT_CONTEXT\n");
    return "output_context";
  }

  process.stderr.write("[scoping-agent:router] VERIFY → INTERACT\n");
  return "interact";
}
