/**
 * Merged component context tool registration.
 *
 * Registers `get_component_context`, the primary merged context tool that
 * calls Storybook MCP + Figma MCP in parallel and returns a single
 * `ComponentContext` JSON combining both data sources.
 *
 * This is the simpler "single-shot" context tool for cases where you just
 * want the raw design + story data without the full scoping pipeline.
 * For design scoping with missing component detection, use `scope_design_components`.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { callStorybookTool, getStorybookClient } from "../storybook/client.js";
import { callFigmaTool } from "../figma/client.js";
import { parseTokens } from "../figma/tokens.js";
import { parseFigmaUrl } from "../figma/url.js";
import type { Config } from "../config.js";

// ── Output type ───────────────────────────────────────────────────────────────

/** Merged Storybook + Figma context returned by `get_component_context` */
export interface ComponentContext {
  _schema: "storybook-figma-mcp/v2";
  /** Which data sources contributed to this context */
  sources: {
    storybook: boolean;
    storybookMode: "external" | "builtin" | "none";
    figma: boolean;
  };
  /** Raw Storybook MCP tool response */
  storybook: unknown;
  /** Figma design tree + parsed design tokens */
  figma: {
    design: unknown;
    tokens: {
      colors: Array<{ name: string; value: string }>;
      spacing: Array<{ name: string; value: string | number; unit?: string }>;
      typography: Array<{ name: string; value: string }>;
      raw: unknown;
    } | null;
  };
}

// ── Tool description builder ──────────────────────────────────────────────────

/**
 * Build the tool description, optionally embedding the default Figma URL.
 *
 * @param config - Server config with optional `defaultFigmaUrl`
 * @returns Multi-line description string
 */
function buildContextToolDescription(config: Config): string {
  const defaultUrlNote = config.defaultFigmaUrl
    ? `\n\nDefault Figma URL pre-configured: ${config.defaultFigmaUrl}\n` +
      `Call with no arguments to use it: get_component_context({})`
    : "";

  return (
    `The primary single-shot context tool. Calls Storybook MCP + Figma MCP in parallel ` +
    `and returns one unified ComponentContext JSON.\n\n` +
    `Accepts a full Figma URL (paste it directly) OR separate figmaNodeId + figmaFileKey.\n\n` +
    `Storybook source is automatic:\n` +
    `  - If your Storybook MCP is running → connects to it\n` +
    `  - If not → uses built-in fallback that reads local .stories.* files\n\n` +
    `Examples:\n` +
    `  get_component_context({ figmaUrl: "https://www.figma.com/design/ABC/Name?node-id=1-2" })\n` +
    `  get_component_context({ figmaNodeId: "1:2", figmaFileKey: "ABC123" })\n` +
    `  get_component_context({ figmaUrl: "...", storybookTool: "get_story", storybookArgs: { componentName: "Button" } })` +
    defaultUrlNote
  );
}

// ── Figma data fetcher ────────────────────────────────────────────────────────

/**
 * Fetch the Figma design tree and optionally design tokens in parallel.
 *
 * @param nodeId       - Figma node ID
 * @param fileKey      - Figma file key (optional)
 * @param includeTokens - Whether to also fetch design tokens
 * @param config       - Server config
 * @returns Object with raw design + raw token data (either may be null on error)
 */
async function fetchFigmaData(
  nodeId: string,
  fileKey: string | undefined,
  includeTokens: boolean,
  config: Config
): Promise<{ design: unknown; tokensRaw: unknown }> {
  const figmaParams: Record<string, unknown> = { nodeId };
  if (fileKey) figmaParams.fileKey = fileKey;

  const [designResult, tokensResult] = await Promise.allSettled([
    callFigmaTool("get_design_context", figmaParams, config),
    includeTokens
      ? callFigmaTool("get_variable_defs", figmaParams, config)
      : Promise.resolve(null),
  ]);

  const design =
    designResult.status === "fulfilled"
      ? designResult.value
      : (() => {
          process.stderr.write(
            `[storybook-figma-mcp] Figma design error: ${(designResult as PromiseRejectedResult).reason}\n`
          );
          return null;
        })();

  const tokensRaw =
    tokensResult.status === "fulfilled" ? tokensResult.value : null;

  return { design, tokensRaw };
}

// ── Token formatter ───────────────────────────────────────────────────────────

/**
 * Parse raw Figma token data into a formatted token summary.
 *
 * @param rawTokenData - Raw value from `get_variable_defs`, or null
 * @returns Formatted token summary, or null if no token data
 */
function formatTokens(rawTokenData: unknown): ComponentContext["figma"]["tokens"] {
  if (!rawTokenData) return null;

  const parsed = parseTokens(rawTokenData);
  return {
    colors: parsed.colors.map((c) => ({ name: c.name, value: c.value })),
    spacing: parsed.spacing.map((s) => ({ name: s.name, value: s.value, unit: s.unit })),
    typography: parsed.typography.map((t) => ({
      name: t.name,
      value: [
        t.fontFamily ? `font-family: ${t.fontFamily}` : "",
        t.fontSize   ? `font-size: ${t.fontSize}`     : "",
        t.fontWeight ? `font-weight: ${t.fontWeight}`  : "",
      ].filter(Boolean).join(", "),
    })),
    raw: rawTokenData,
  };
}

// ── Tool registration ─────────────────────────────────────────────────────────

/**
 * Register the `get_component_context` MCP tool on the server.
 *
 * @param server - The MCP server instance to register the tool on
 * @param config - Server config with Figma and Storybook MCP URLs
 */
export function registerContextTools(server: McpServer, config: Config): void {
  server.registerTool(
    "get_component_context",
    {
      description: buildContextToolDescription(config),
      inputSchema: {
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
          .describe("Figma node ID (e.g. '1:2'). Use figmaUrl instead when possible."),
        figmaFileKey: z
          .string()
          .optional()
          .describe("Figma file key. Use figmaUrl instead when possible."),
        storybookTool: z
          .string()
          .optional()
          .describe(
            "Storybook MCP tool to call. Defaults to 'get_all_stories_metadata'. " +
            "Use list_storybook_tools to discover options."
          ),
        storybookArgs: z
          .record(z.unknown())
          .optional()
          .describe("Arguments for the Storybook MCP tool"),
        includeTokens: z
          .boolean()
          .optional()
          .describe(
            "Fetch Figma design tokens (colors, spacing, typography) via get_variable_defs. " +
            "Default: true."
          ),
      },
    },
    async ({
      figmaUrl: figmaUrlArg,
      figmaNodeId,
      figmaFileKey,
      storybookTool,
      storybookArgs,
      includeTokens = true,
    }) => {
      // ── Resolve Figma coordinates ──────────────────────────────────────────
      const figmaUrl = figmaUrlArg ?? config.defaultFigmaUrl;
      let resolvedNodeId = figmaNodeId;
      let resolvedFileKey = figmaFileKey;

      if (figmaUrl) {
        const parsedUrl = parseFigmaUrl(figmaUrl);
        if (!parsedUrl) {
          return {
            isError: true,
            content: [{
              type: "text",
              text: `Cannot parse Figma URL: "${figmaUrl}". ` +
                    `Expected: https://www.figma.com/design/FILE_KEY/Name?node-id=1-2`,
            }],
          };
        }
        resolvedFileKey = parsedUrl.fileKey;
        resolvedNodeId = parsedUrl.nodeId || resolvedNodeId;
      }

      if (!resolvedNodeId && !storybookTool) {
        return {
          isError: true,
          content: [{ type: "text", text: "Provide figmaUrl (or figmaNodeId) and/or storybookTool." }],
        };
      }

      // ── Detect Storybook mode and pick default tool ────────────────────────
      const { usingBuiltin } = await getStorybookClient(config);
      const effectiveStorybookTool =
        storybookTool ?? (usingBuiltin ? "get_all_stories_metadata" : undefined);

      // ── Fetch Storybook data ───────────────────────────────────────────────
      const storybookResult = await (effectiveStorybookTool
        ? callStorybookTool(effectiveStorybookTool, storybookArgs ?? {}, config)
            .catch((error) => {
              process.stderr.write(
                `[storybook-figma-mcp] Storybook MCP error: ${error}\n`
              );
              return { error: String(error) };
            })
        : Promise.resolve(null));

      // ── Fetch Figma data ───────────────────────────────────────────────────
      const { design: figmaDesign, tokensRaw } = resolvedNodeId
        ? await fetchFigmaData(resolvedNodeId, resolvedFileKey, includeTokens, config)
        : { design: null, tokensRaw: null };

      // ── Assemble context ───────────────────────────────────────────────────
      const context: ComponentContext = {
        _schema: "storybook-figma-mcp/v2",
        sources: {
          storybook: !!effectiveStorybookTool && storybookResult !== null,
          storybookMode: effectiveStorybookTool
            ? usingBuiltin ? "builtin" : "external"
            : "none",
          figma: !!resolvedNodeId && figmaDesign !== null,
        },
        storybook: storybookResult,
        figma: {
          design: figmaDesign,
          tokens: formatTokens(tokensRaw),
        },
      };

      return {
        content: [{ type: "text", text: JSON.stringify(context, null, 2) }],
      };
    }
  );
}
