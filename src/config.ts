/**
 * Server configuration loading.
 *
 * Reads environment variables and CLI overrides to produce a `Config` object
 * used throughout the server.  All URL defaults point to local dev instances;
 * remote Figma MCP requires a FIGMA_API_KEY.
 */

// ── Default URLs ────────────────────────────────────────────────────────────────

/** Default Storybook MCP URL (Storybook 8+ with MCP plugin) */
const DEFAULT_STORYBOOK_MCP_URL = "http://localhost:6006/mcp";

/**
 * Default Figma Desktop MCP URL.
 * Figma Desktop uses the SSE transport at /mcp (POST endpoint, streamable HTTP with session management).
 */
const DEFAULT_FIGMA_DESKTOP_MCP_URL = "http://127.0.0.1:3845/mcp";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[storybook-figma-mcp]";

// ── Config interface ────────────────────────────────────────────────────────────

/** Runtime configuration for the storybook-figma-mcp bridge server */
export interface Config {
  /** Full URL to the Storybook MCP endpoint */
  storybookMcpUrl: string;
  /** Full URL to the Figma MCP endpoint (Desktop or remote) */
  figmaMcpUrl: string;
  /** Figma personal access token (required for remote MCP only) */
  figmaApiKey?: string;
  /** Default Figma design URL pre-configured via CLI or env var */
  defaultFigmaUrl?: string;
}

// ── Config loader ───────────────────────────────────────────────────────────────

/**
 * Build a `Config` object by merging CLI overrides with environment variables
 * and falling back to sensible defaults.
 *
 * @param overrides - Partial config from CLI arguments or programmatic callers
 * @returns Complete `Config` object ready to use
 */
export function loadConfig(overrides: Partial<Config> = {}): Config {
  const storybookMcpUrl =
    overrides.storybookMcpUrl ??
    process.env.STORYBOOK_MCP_URL ??
    DEFAULT_STORYBOOK_MCP_URL;

  const figmaMcpUrl =
    overrides.figmaMcpUrl ??
    process.env.FIGMA_MCP_URL ??
    DEFAULT_FIGMA_DESKTOP_MCP_URL;

  const figmaApiKey =
    overrides.figmaApiKey ?? process.env.FIGMA_API_KEY;

  const defaultFigmaUrl =
    overrides.defaultFigmaUrl ?? process.env.FIGMA_DEFAULT_URL;

  warnIfRemoteFigmaMissingKey(figmaMcpUrl, figmaApiKey);

  return { storybookMcpUrl, figmaMcpUrl, figmaApiKey, defaultFigmaUrl };
}

/**
 * Emit a warning if a remote Figma MCP URL is configured but no API key is set.
 *
 * Remote Figma MCP (https://mcp.figma.com) requires authentication.
 * Figma Desktop MCP (http://127.0.0.1) does not.
 *
 * @param figmaMcpUrl - The configured Figma MCP URL
 * @param figmaApiKey - The configured Figma API key (or undefined)
 */
function warnIfRemoteFigmaMissingKey(
  figmaMcpUrl: string,
  figmaApiKey: string | undefined
): void {
  const isRemoteFigma = figmaMcpUrl.startsWith("https://");
  if (isRemoteFigma && !figmaApiKey) {
    process.stderr.write(
      `${LOG_TAG} Warning: FIGMA_API_KEY not set. Remote Figma MCP requires it.\n`
    );
  }
}
