/**
 * MCP tool registration for `scope_design_components`.
 *
 * This file is a thin wrapper: it accepts the MCP tool call parameters,
 * builds the initial LangGraph state, invokes the scoping agent graph,
 * and returns the final result JSON to the caller.
 *
 * Two-call flow:
 *   1st call  — Figma URL + optional framework
 *               → graph runs INGEST → MATCH → VERIFY → INTERACT (if gaps)
 *               → returns { state: "INTERACT", ... } asking how to proceed
 *
 *   2nd call  — same params + `resolution: 'build_in_library' | 'stubs' | 'reduce_scope'`
 *               → verifyNode sees resolution and forces counts to zero
 *               → graph routes to OUTPUT_CONTEXT
 *               → returns { state: "OUTPUT_CONTEXT", copyBelowBlock: "..." }
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { parseFigmaUrl } from "../figma/url.js";
import { buildScopingGraph } from "./scoping-agent/graph.js";
import type { Config } from "../config.js";
import type { AgentState, Resolution, StorybookMode } from "./scoping-types.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent]";

// ── Tool input schema ──────────────────────────────────────────────────────────

/** Zod schema for the `scope_design_components` tool inputs */
const SCOPE_TOOL_SCHEMA = {
  figmaUrl: z
    .string()
    .optional()
    .describe(
      "Full Figma design URL — paste directly from Figma " +
      "(e.g. https://www.figma.com/design/ABC/Name?node-id=1-2)"
    ),
  figmaNodeId: z
    .string()
    .optional()
    .describe("Figma node ID if not using figmaUrl (e.g. '1:2')"),
  figmaFileKey: z
    .string()
    .optional()
    .describe("Figma file key if not using figmaUrl (e.g. 'ABC123XYZ')"),
  framework: z
    .string()
    .optional()
    .describe(
      "Target framework: react, vue, svelte, angular, etc. Default: react"
    ),
  resolution: z
    .enum(["build_in_library", "stubs", "reduce_scope"])
    .optional()
    .describe(
      "Second-call param: how to handle missing/partial components. " +
      "build_in_library — build them as proper Storybook stories. " +
      "stubs — use minimal stub implementations for now. " +
      "reduce_scope — exclude missing components from the build spec."
    ),
  customStubPaths: z
    .record(z.string())
    .optional()
    .describe(
      "Map of component name → file path for custom stub locations. " +
      "Used when resolution = stubs. Example: { Button: './stubs/Button.tsx' }"
    ),
};

// ── Tool description ───────────────────────────────────────────────────────────

/**
 * Build the tool description string, optionally embedding the default Figma URL.
 *
 * @param config - Server config with optional defaultFigmaUrl
 * @returns Multi-line description string for the MCP tool
 */
function buildToolDescription(config: Config): string {
  const defaultUrlNote = config.defaultFigmaUrl
    ? `\n\nDefault Figma URL pre-configured: ${config.defaultFigmaUrl}`
    : "";

  return (
    `LangGraph-powered design scoping agent: INGEST → MATCH → VERIFY → INTERACT | OUTPUT_CONTEXT\n` +
    `\n` +
    `How it works:\n` +
    `  1. Fetches the Figma design tree (get_design_context + get_variable_defs)\n` +
    `  2. Fetches the Storybook component inventory + optional Code Connect map\n` +
    `  3. Classifies each Figma component as Available / Partial / Missing\n` +
    `  4. If all available → returns OUTPUT_CONTEXT (ready to build)\n` +
    `     If gaps found   → returns INTERACT (asks how to resolve them)\n` +
    `\n` +
    `Second call:\n` +
    `  Add resolution: 'build_in_library' | 'stubs' | 'reduce_scope'\n` +
    `  → returns OUTPUT_CONTEXT with copyBelowBlock to paste into your AI tool\n` +
    `\n` +
    `Framework-agnostic. Works with React, Vue, Svelte, Angular, etc.` +
    defaultUrlNote
  );
}

// ── MCP response helpers ───────────────────────────────────────────────────────

/**
 * Build the success MCP content block from a serialised result object.
 *
 * @param resultObject - The finalResult from the scoping graph
 * @returns MCP content array with the JSON text
 */
function successContent(
  resultObject: unknown
): Array<{ type: "text"; text: string }> {
  return [{ type: "text", text: JSON.stringify(resultObject, null, 2) }];
}

/**
 * Build an MCP error content block with a human-readable message.
 *
 * @param message - Error message to return to the caller
 * @returns MCP content array with the error text
 */
function errorContent(
  message: string
): Array<{ type: "text"; text: string }> {
  return [{ type: "text", text: message }];
}

// ── Tool registration ──────────────────────────────────────────────────────────

/**
 * Register the `scope_design_components` MCP tool on the server.
 *
 * The compiled scoping graph is created once here (capturing the config)
 * and reused for every tool call.
 *
 * @param server - The MCP server instance to register the tool on
 * @param config - Server config with Figma and Storybook MCP URLs
 */
export function registerScopingTools(server: McpServer, config: Config): void {
  // Build the graph once; it captures `config` via closure
  const scopingGraph = buildScopingGraph(config);

  server.registerTool(
    "scope_design_components",
    {
      description: buildToolDescription(config),
      inputSchema: SCOPE_TOOL_SCHEMA,
    },
    async ({
      figmaUrl: figmaUrlArg,
      figmaNodeId,
      figmaFileKey,
      framework = "react",
      resolution,
      customStubPaths,
    }) => {
      // ── Resolve Figma coordinates ────────────────────────────────────────
      const figmaUrl = figmaUrlArg ?? config.defaultFigmaUrl;
      let resolvedNodeId = figmaNodeId;
      let resolvedFileKey = figmaFileKey;

      if (figmaUrl) {
        const parsed = parseFigmaUrl(figmaUrl);
        if (!parsed) {
          return {
            isError: true,
            content: errorContent(
              `Cannot parse Figma URL: "${figmaUrl}". ` +
              `Expected: https://www.figma.com/design/FILE_KEY/Name?node-id=1-2`
            ),
          };
        }
        resolvedFileKey = resolvedFileKey ?? parsed.fileKey;
        resolvedNodeId = resolvedNodeId ?? (parsed.nodeId || undefined);
      }

      if (!resolvedNodeId && !figmaUrl) {
        return {
          isError: true,
          content: errorContent(
            "Provide figmaUrl (e.g. https://www.figma.com/design/...) " +
            "or both figmaNodeId + figmaFileKey."
          ),
        };
      }

      // ── Build initial graph state ────────────────────────────────────────
      const initialState = {
        figmaUrl:           figmaUrl ?? undefined,
        figmaFileKey:       resolvedFileKey ?? undefined,
        figmaNodeId:        resolvedNodeId ?? undefined,
        framework,
        resolution:         resolution as Resolution | undefined,
        customStubPaths:    customStubPaths ?? {},
        currentState:       "INGEST" as AgentState,
        stateReason:        "",
        figmaDesign:          null,
        figmaTokensRaw:       null,
        figmaScreenshot:      null,
        availableFigmaTools:  [],
        requiredComponents:   [],
        storybookInventory:    [],
        storybookMode:         "none" as StorybookMode,
        storybookStoryDetails: {},
        matchedComponents:     [],
        missingCount:       0,
        partialCount:       0,
        ingestRetries:      0,
        matchRetries:       0,
        fullPassCount:      0,
        finalResult:        null,
      };

      process.stderr.write(
        `${LOG_TAG} Starting scope_design_components\n` +
        `${LOG_TAG}   nodeId: ${resolvedNodeId ?? "(from URL)"}\n` +
        `${LOG_TAG}   framework: ${framework}\n` +
        (resolution ? `${LOG_TAG}   resolution: ${resolution}\n` : "")
      );

      // ── Invoke the scoping graph ─────────────────────────────────────────
      let finalState: typeof initialState & { finalResult: unknown };
      try {
        finalState = await scopingGraph.invoke(initialState) as typeof finalState;
      } catch (graphError) {
        process.stderr.write(`${LOG_TAG} Graph execution error: ${graphError}\n`);
        return {
          isError: true,
          content: errorContent(
            `Scoping agent failed unexpectedly: ${graphError}. ` +
            `Check that Figma Desktop and Storybook are running.`
          ),
        };
      }

      // ── Return the final result ──────────────────────────────────────────
      if (!finalState.finalResult) {
        return {
          isError: true,
          content: errorContent(
            `Scoping agent completed but produced no result. ` +
            `Last state: ${finalState.currentState}. Reason: ${finalState.stateReason}`
          ),
        };
      }

      process.stderr.write(
        `${LOG_TAG} Completed → state: ${finalState.currentState}\n`
      );

      // ── Build response content ───────────────────────────────────────────
      // Always include the JSON analysis first.
      // If a Figma screenshot was captured, include it as an image content item
      // so Claude can visually verify reusability: "does this Figma design
      // component look like the Storybook component?" → reuse YES/NO.
      const responseContent: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [...successContent(finalState.finalResult)];

      const screenshot = (finalState as Record<string, unknown>).figmaScreenshot as string | null;
      if (screenshot) {
        responseContent.push({
          type: "image",
          data: screenshot,
          mimeType: "image/png",
        });
        process.stderr.write(`${LOG_TAG} Included Figma screenshot in response\n`);
      }

      return { content: responseContent };
    }
  );
}
