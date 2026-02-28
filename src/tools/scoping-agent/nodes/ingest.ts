/**
 * INGEST node — the first node in the scoping pipeline.
 *
 * Responsibilities:
 *   1. Parse the Figma URL into fileKey + nodeId (if not already resolved)
 *   2. Discover all available Figma MCP tools (for feature detection)
 *   3. Fetch the Figma design context via `get_design_context`
 *   4. Fetch a screenshot via `get_screenshot` (if the Figma MCP supports it)
 *      — the screenshot is passed back in the MCP response so Claude can
 *        visually verify whether a Storybook component fits the Figma design
 *   5. Optionally fetch design tokens via `get_variable_defs`
 *   6. Walk the design tree to extract required components (using mainComponent.name)
 *   7. Retry once if the design fetch fails
 *   8. Set currentState = STUCK if all attempts fail
 */
import { parseFigmaUrl } from "../../../figma/url.js";
import { callFigmaTool, listFigmaTools } from "../../../figma/client.js";
import { extractComponentsFromTree } from "../component-extractor.js";
import type { ScopingStateType } from "../state.js";
import type { Config } from "../../../config.js";

/** Log tag used for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:ingest]";

/**
 * Possible tool names for fetching a screenshot from the Figma MCP.
 * Different versions of the Figma MCP Desktop use different names.
 * We try them in order and use the first one that succeeds.
 */
const SCREENSHOT_TOOL_NAMES = [
  "get_screenshot",
  "get_node_image",
  "export_node_as_image",
  "get_image",
  "capture_frame",
];

// ── Param builders ─────────────────────────────────────────────────────────────

function buildParams(
  nodeId: string,
  fileKey: string | undefined
): Record<string, unknown> {
  return fileKey ? { nodeId, fileKey } : { nodeId };
}

// ── Design context fetch ───────────────────────────────────────────────────────

async function fetchDesignWithRetry(
  nodeId: string,
  fileKey: string | undefined,
  config: Config
): Promise<{ design: unknown; retryCount: number }> {
  try {
    const design = await callFigmaTool("get_design_context", buildParams(nodeId, fileKey), config);
    return { design, retryCount: 0 };
  } catch (firstError) {
    process.stderr.write(`${LOG_TAG} get_design_context failed (attempt 1): ${firstError}\n`);
    try {
      const design = await callFigmaTool("get_design_context", { nodeId }, config);
      return { design, retryCount: 1 };
    } catch (retryError) {
      throw new Error(`get_design_context failed on both attempts.\nFirst: ${firstError}\nRetry: ${retryError}`);
    }
  }
}

// ── Screenshot fetch ───────────────────────────────────────────────────────────

/**
 * Extract base64 image data from a Figma MCP screenshot tool response.
 *
 * Handles multiple response shapes:
 *   A) MCP image content:  { content: [{ type: "image", data: "base64...", mimeType: "..." }] }
 *   B) Text with data URI: { content: [{ type: "text", text: "data:image/png;base64,..." }] }
 *   C) Direct base64:      { content: [{ type: "text", text: "base64EncodedString..." }] }
 *
 * Returns the raw base64 string (no data URI prefix) or null if not found.
 */
function extractImageBase64(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;

  const res = response as Record<string, unknown>;
  if (!Array.isArray(res.content)) return null;

  for (const item of res.content as Array<Record<string, unknown>>) {
    // Shape A: direct image content item
    if (item.type === "image" && typeof item.data === "string" && item.data.length > 100) {
      return item.data;
    }
    // Shape B / C: text content that is a data URI or raw base64
    if (item.type === "text" && typeof item.text === "string") {
      const text = item.text.trim();
      if (text.startsWith("data:image/")) {
        // Strip the "data:image/png;base64," prefix
        const base64 = text.split(",")[1];
        if (base64) return base64;
      }
      // Heuristic: long string of base64 chars with no spaces is likely raw base64
      if (text.length > 200 && /^[A-Za-z0-9+/]+=*$/.test(text)) {
        return text;
      }
    }
  }

  return null;
}

/**
 * Try to fetch a screenshot of the Figma node using whichever screenshot
 * tool the connected Figma MCP supports.
 *
 * Returns base64 PNG string or null if no screenshot tool is available.
 *
 * @param nodeId          - Figma node ID to screenshot
 * @param fileKey         - Figma file key (optional)
 * @param availableTools  - Tool names the Figma MCP exposes
 * @param config          - Server config
 */
async function fetchScreenshot(
  nodeId: string,
  fileKey: string | undefined,
  availableTools: Set<string>,
  config: Config
): Promise<string | null> {
  // Only try tools that are actually available on this MCP instance
  const candidates = SCREENSHOT_TOOL_NAMES.filter((t) => availableTools.has(t));

  if (candidates.length === 0) {
    process.stderr.write(`${LOG_TAG} No screenshot tool available on this Figma MCP\n`);
    return null;
  }

  for (const toolName of candidates) {
    try {
      process.stderr.write(`${LOG_TAG} Trying screenshot tool: ${toolName}\n`);
      const result = await callFigmaTool(toolName, buildParams(nodeId, fileKey), config);
      const base64 = extractImageBase64(result);
      if (base64) {
        process.stderr.write(`${LOG_TAG} ✓ Screenshot captured via ${toolName} (${Math.round(base64.length * 0.75 / 1024)}KB)\n`);
        return base64;
      }
      process.stderr.write(`${LOG_TAG} ${toolName} returned no image data\n`);
    } catch (err) {
      process.stderr.write(`${LOG_TAG} ${toolName} failed: ${err}\n`);
    }
  }

  return null;
}

// ── Token fetch ────────────────────────────────────────────────────────────────

async function fetchTokensSafely(
  nodeId: string,
  fileKey: string | undefined,
  config: Config
): Promise<unknown> {
  try {
    return await callFigmaTool("get_variable_defs", buildParams(nodeId, fileKey), config);
  } catch (error) {
    process.stderr.write(`${LOG_TAG} get_variable_defs failed (non-fatal): ${error}\n`);
    return null;
  }
}

// ── INGEST node ────────────────────────────────────────────────────────────────

export async function ingestNode(
  state: ScopingStateType,
  config: Config
): Promise<Partial<ScopingStateType>> {
  process.stderr.write(`${LOG_TAG} Starting INGEST\n`);

  // ── Resolve Figma coordinates ──────────────────────────────────────────────
  let resolvedNodeId = state.figmaNodeId;
  let resolvedFileKey = state.figmaFileKey;

  if (state.figmaUrl && !resolvedNodeId) {
    const parsed = parseFigmaUrl(state.figmaUrl);
    if (!parsed) {
      return { currentState: "STUCK", stateReason: `Cannot parse Figma URL: "${state.figmaUrl}"` };
    }
    resolvedFileKey = parsed.fileKey;
    resolvedNodeId = parsed.nodeId || undefined;
  }

  if (!resolvedNodeId) {
    return { currentState: "STUCK", stateReason: "No Figma node ID. Provide figmaUrl or figmaNodeId." };
  }

  // ── Discover all available Figma MCP tools ─────────────────────────────────
  // This tells us whether screenshot tools are available and logs the full manifest
  // so developers know exactly what Figma data this tool has access to.
  let availableToolNames: string[] = [];
  const availableToolSet = new Set<string>();

  try {
    const figmaTools = await listFigmaTools(config);
    availableToolNames = figmaTools.map((t) => t.name);
    for (const name of availableToolNames) availableToolSet.add(name);
    process.stderr.write(
      `${LOG_TAG} Figma MCP tools (${availableToolNames.length}): ${availableToolNames.join(", ")}\n`
    );
  } catch {
    process.stderr.write(`${LOG_TAG} Could not list Figma tools (non-fatal)\n`);
  }

  // ── Fetch design context ───────────────────────────────────────────────────
  let figmaDesign: unknown;
  let ingestRetries = state.ingestRetries ?? 0;

  try {
    const result = await fetchDesignWithRetry(resolvedNodeId, resolvedFileKey, config);
    figmaDesign = result.design;
    ingestRetries += result.retryCount;
  } catch (error) {
    process.stderr.write(`${LOG_TAG} INGEST failed: ${error}\n`);
    return {
      currentState: "STUCK",
      stateReason: `Figma get_design_context failed: ${error}`,
      ingestRetries: ingestRetries + 1,
    };
  }

  // ── Fetch screenshot ───────────────────────────────────────────────────────
  // The screenshot is passed back in the final MCP response as an image content
  // item. This lets Claude visually verify: "does this Figma design component
  // look like the Storybook component? → reusable YES/NO"
  const figmaScreenshot = await fetchScreenshot(
    resolvedNodeId,
    resolvedFileKey,
    availableToolSet,
    config
  );

  // ── Fetch design tokens (optional) ────────────────────────────────────────
  const figmaTokensRaw = await fetchTokensSafely(resolvedNodeId, resolvedFileKey, config);

  // ── Extract components from the design tree ────────────────────────────────
  // Uses mainComponent.name for INSTANCE nodes (the real library component name,
  // not the designer-renamed display name like "Hero CTA Button").
  const requiredComponents = extractComponentsFromTree(figmaDesign);
  process.stderr.write(
    `${LOG_TAG} Extracted ${requiredComponents.length} components: ` +
    `${requiredComponents.slice(0, 6).map(c => c.name).join(", ")}` +
    (requiredComponents.length > 6 ? ` +${requiredComponents.length - 6} more` : "") + "\n"
  );

  return {
    currentState: "MATCH",
    stateReason: `Ingested ${requiredComponents.length} components from Figma`,
    figmaNodeId: resolvedNodeId,
    figmaFileKey: resolvedFileKey,
    figmaDesign,
    figmaTokensRaw,
    figmaScreenshot,
    availableFigmaTools: availableToolNames,
    requiredComponents,
    ingestRetries,
    fullPassCount: (state.fullPassCount ?? 0) + 1,
  };
}
