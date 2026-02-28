/**
 * MCP server factory.
 *
 * Creates and configures the `storybook-figma-mcp` MCP server, registering
 * all tools from the Storybook, Figma, context, and scoping modules.
 * The server is transport-agnostic — the CLI wires it to StdioServerTransport.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import { registerStorybookTools } from "./tools/storybook-tools.js";
import { registerFigmaTools } from "./tools/figma-tools.js";
import { registerContextTools } from "./tools/context-tools.js";
import { registerScopingTools } from "./tools/scoping-tools.js";

/** Current server version — keep in sync with package.json */
const SERVER_VERSION = "0.6.1";

/**
 * Create and configure the MCP server instance.
 *
 * Registers all tools in order: Storybook proxy → Figma proxy →
 * merged context → scoping agent.
 *
 * @param config - Runtime config with MCP URLs and API keys
 * @returns Configured `McpServer` ready to connect to a transport
 */
export function createServer(config: Config): McpServer {
  const server = new McpServer({
    name: "storybook-figma-mcp",
    version: SERVER_VERSION,
  });

  registerStorybookTools(server, config);
  registerFigmaTools(server, config);
  registerContextTools(server, config);
  registerScopingTools(server, config);

  return server;
}
