/**
 * CLI entry point for storybook-figma-mcp.
 *
 * Parses CLI arguments and environment variables, creates the MCP server,
 * and connects it to a StdioServerTransport so it works with Claude Code,
 * Cursor, and any other MCP host that communicates over stdin/stdout.
 *
 * Usage:
 *   storybook-figma-mcp [figma-url] [options]
 *   storybook-figma-mcp start [figma-url] [options]
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";

// ── Help text ─────────────────────────────────────────────────────────────────

const HELP_TEXT = `
storybook-figma-mcp — Bridges Storybook MCP + Figma MCP into a unified context server

Usage:
  storybook-figma-mcp [figma-url] [options]
  storybook-figma-mcp start [figma-url] [options]

Arguments:
  figma-url                  (Optional) Default Figma design URL — pre-configure your Figma file
                             so the AI can call get_component_context with no arguments.
                             e.g. https://www.figma.com/design/ABC123/MyApp?node-id=1-2

Options:
  --storybook-mcp-url <url>  Storybook MCP server URL
                             (default: http://localhost:6006/mcp)
  --figma-mcp-url <url>      Figma MCP server URL
                             (default: http://127.0.0.1:3845/mcp for Figma Desktop)
                             (use https://mcp.figma.com/mcp for Figma Remote)
  --figma-api-key <key>      Figma API key (required for remote Figma MCP only)
  --help, -h                 Show this help

Environment variables:
  STORYBOOK_MCP_URL          Storybook MCP server URL
  FIGMA_MCP_URL              Figma MCP server URL
  FIGMA_API_KEY              Figma personal access token (remote only)
  FIGMA_DEFAULT_URL          Default Figma design URL

MCP Tools exposed:
  Storybook (proxied):
    list_storybook_tools     List all tools from the Storybook MCP server
    call_storybook_tool      Call any Storybook MCP tool by name

  Figma (proxied):
    list_figma_tools         List all tools from the Figma MCP server
    call_figma_tool          Call any Figma MCP tool by name

  Merged:
    get_component_context    Call Storybook MCP + Figma MCP in parallel,
                             merge both responses into one ComponentContext JSON

  Scoping agent:
    scope_design_components  LangGraph pipeline: INGEST → MATCH → VERIFY → INTERACT | OUTPUT_CONTEXT
                             First call returns INTERACT if components are missing.
                             Second call with resolution= returns OUTPUT_CONTEXT + copyBelowBlock.

Add to Claude Code:
  claude mcp add storybook-figma-mcp -- storybook-figma-mcp https://www.figma.com/design/...

Add to Cursor / any MCP host:
  { "command": "storybook-figma-mcp", "args": ["https://www.figma.com/design/ABC/Name?node-id=1-2"] }
`;

// ── Argument parser ───────────────────────────────────────────────────────────

/**
 * Parse CLI arguments into a key-value map.
 *
 * Handles:
 *   --flag value     → { flag: "value" }
 *   --flag           → { flag: "true" }
 *   --help / -h      → { help: "true" }
 *   https://...      → { "figma-url": "https://..." }
 *
 * @param argv - Array of raw CLI arguments (typically `process.argv.slice(2)`)
 * @returns Key-value map of parsed arguments
 */
function parseCliArgs(argv: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      parsed.help = "true";
    } else if (arg.startsWith("--")) {
      const flagName = arg.slice(2);
      const nextArg = argv[i + 1];
      if (nextArg && !nextArg.startsWith("--")) {
        parsed[flagName] = nextArg;
        i++; // Consume the value argument
      } else {
        parsed[flagName] = "true";
      }
    } else if (arg.startsWith("https://") || arg.startsWith("http://")) {
      parsed["figma-url"] = arg;
    }
  }

  return parsed;
}

// ── Server startup ────────────────────────────────────────────────────────────

/**
 * Start the MCP bridge server with the given parsed CLI arguments.
 *
 * @param cliArgs - Parsed CLI arguments from `parseCliArgs`
 */
async function startServer(cliArgs: Record<string, string>): Promise<void> {
  const config = loadConfig({
    storybookMcpUrl: cliArgs["storybook-mcp-url"],
    figmaMcpUrl:     cliArgs["figma-mcp-url"],
    figmaApiKey:     cliArgs["figma-api-key"],
    defaultFigmaUrl: cliArgs["figma-url"],
  });

  process.stderr.write(
    `[storybook-figma-mcp] Starting MCP bridge server\n` +
    `  Storybook MCP : ${config.storybookMcpUrl}\n` +
    `  Figma MCP     : ${config.figmaMcpUrl}\n` +
    `  Figma key     : ${config.figmaApiKey ? "set" : "not set (ok for Desktop)"}\n` +
    (config.defaultFigmaUrl ? `  Default Figma : ${config.defaultFigmaUrl}\n` : "")
  );

  const server = createServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// ── Main ──────────────────────────────────────────────────────────────────────

/**
 * CLI entry point.
 *
 * Strips the optional `start` subcommand, parses remaining args, and either
 * shows help or starts the server.
 */
async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);

  // Allow `storybook-figma-mcp start [...]` as an alias for the default command
  const effectiveArgs = rawArgs[0] === "start" ? rawArgs.slice(1) : rawArgs;
  const cliArgs = parseCliArgs(effectiveArgs);

  if (cliArgs.help) {
    process.stdout.write(HELP_TEXT + "\n");
    process.exit(0);
  }

  await startServer(cliArgs);
}

main().catch((error) => {
  process.stderr.write(`[storybook-figma-mcp] Fatal error: ${error}\n`);
  process.exit(1);
});
