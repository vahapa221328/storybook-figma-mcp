/**
 * STUCK node — terminal node for unrecoverable errors.
 *
 * Reached when INGEST or MATCH fails after all retries, or when the
 * agent enters an impossible state.  Formats a `StuckResult` that tells
 * the developer exactly what was attempted, what blocked progress, and
 * one concrete question to resolve the situation.
 */
import type { StuckResult } from "../../scoping-types.js";
import type { ScopingStateType } from "../state.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:stuck]";

/**
 * Execute the STUCK phase of the scoping pipeline.
 *
 * Reads the `stateReason` set by whichever node triggered the failure
 * and builds a `StuckResult` with actionable recovery instructions.
 *
 * @param state - Current scoping agent state
 * @returns Partial state update with finalResult set to a StuckResult
 */
export function stuckNode(
  state: ScopingStateType
): Partial<ScopingStateType> {
  const blockedOn = state.stateReason || "Unknown error — check stderr logs for details";
  process.stderr.write(`${LOG_TAG} STUCK: ${blockedOn}\n`);

  // Build a list of what was attempted
  const attempted = buildAttemptedList(state);

  // Pick a targeted recovery question based on what failed
  const question = buildRecoveryQuestion(state);

  const stuckResult: StuckResult = {
    _schema: "storybook-figma-mcp/design-scope/v2",
    state: "STUCK",
    stateReason: blockedOn,
    attempted,
    blockedOn,
    question,
  };

  return {
    currentState: "STUCK",
    stateReason: blockedOn,
    finalResult: stuckResult,
  };
}

/**
 * Build a list of steps that were attempted before getting stuck.
 *
 * @param state - Current scoping agent state
 * @returns Array of human-readable strings describing attempted actions
 */
function buildAttemptedList(state: ScopingStateType): string[] {
  const attempted: string[] = [];

  const hasNodeId = !!(state.figmaNodeId ?? state.figmaUrl);
  if (hasNodeId) {
    attempted.push(
      `Parsed Figma URL: ${state.figmaUrl ?? `node ${state.figmaNodeId}`}`
    );
  }

  const figmaRetries = state.ingestRetries ?? 0;
  if (figmaRetries > 0) {
    attempted.push(
      `Called get_design_context (${figmaRetries} retries)`
    );
  } else if (hasNodeId) {
    attempted.push("Called get_design_context");
  }

  const matchRetries = state.matchRetries ?? 0;
  if (matchRetries > 0) {
    attempted.push(
      `Fetched Storybook inventory (${matchRetries} retries)`
    );
  } else if (state.storybookMode) {
    attempted.push(
      `Fetched Storybook inventory (mode: ${state.storybookMode})`
    );
  }

  const componentCount = state.requiredComponents?.length ?? 0;
  if (componentCount > 0) {
    attempted.push(`Extracted ${componentCount} components from Figma tree`);
  }

  return attempted.length > 0 ? attempted : ["Initialising scoping agent"];
}

/**
 * Pick the most relevant recovery question based on which state field caused the failure.
 *
 * @param state - Current scoping agent state
 * @returns A single, concrete question the developer can answer to unblock
 */
function buildRecoveryQuestion(state: ScopingStateType): string {
  const reason = (state.stateReason ?? "").toLowerCase();

  if (reason.includes("figma url") || reason.includes("parse")) {
    return (
      "Is the Figma URL in the correct format? " +
      "Expected: https://www.figma.com/design/FILE_KEY/Name?node-id=1-2"
    );
  }

  if (reason.includes("get_design_context") || reason.includes("figma")) {
    return (
      "Is Figma Desktop running with MCP enabled? " +
      "Check that the Figma MCP server is accessible at the configured URL. " +
      "Try opening Figma Desktop → Preferences → Enable MCP."
    );
  }

  if (reason.includes("storybook")) {
    return (
      "Is Storybook running with MCP enabled? " +
      "Start Storybook with `npm run storybook` and ensure it's at the configured URL. " +
      "Or set STORYBOOK_MCP_URL to the correct address."
    );
  }

  if (reason.includes("node id") || reason.includes("nodeid")) {
    return (
      "Please provide a specific Figma node ID. " +
      "In Figma, right-click a frame or component → Copy/Paste as → Copy link, " +
      "then pass that URL as `figmaUrl`."
    );
  }

  return (
    "Check the stderr logs for details. " +
    "Ensure both Figma Desktop (with MCP) and Storybook are running, " +
    "then try calling scope_design_components again."
  );
}
