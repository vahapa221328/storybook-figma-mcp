/**
 * Figma proxy tool registration.
 *
 * Registers two MCP tools that proxy calls to the connected Figma MCP server:
 *   `list_figma_tools` — discover what tools the Figma MCP exposes
 *   `call_figma_tool`  — call any Figma MCP tool by name with arguments
 *
 * Available Figma MCP tools include: get_design_context, get_variable_defs,
 * get_metadata, get_code_connect_map, get_screenshot, generate_diagram, etc.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { callFigmaTool, listFigmaTools } from "../figma/client.js";
import type { Config } from "../config.js";

/**
 * Register Figma proxy tools on the MCP server.
 *
 * @param server - The MCP server instance to register tools on
 * @param config - Server config with `figmaMcpUrl` and optional `figmaApiKey`
 */
export function registerFigmaTools(server: McpServer, config: Config): void {
  // ── list_figma_tools ─────────────────────────────────────────────────────────
  server.registerTool(
    "list_figma_tools",
    {
      description:
        "List all tools available on the connected Figma MCP server. " +
        "Use this to discover tools like get_design_context, get_variable_defs, " +
        "get_metadata, get_code_connect_map, get_screenshot, etc.",
      inputSchema: {},
    },
    async () => {
      const tools = await listFigmaTools(config);
      const responsePayload = {
        figmaMcpUrl: config.figmaMcpUrl,
        toolCount: tools.length,
        tools,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(responsePayload, null, 2) }],
      };
    }
  );

  // ── call_figma_tool ──────────────────────────────────────────────────────────
  server.registerTool(
    "call_figma_tool",
    {
      description:
        "Call any tool on the connected Figma MCP server and return its raw response. " +
        "Use list_figma_tools to see all available tools. " +
        "Common tools: get_design_context (design tree), get_variable_defs (tokens), " +
        "get_metadata (file info), get_code_connect_map (code mappings).",
      inputSchema: {
        tool: z
          .string()
          .describe("The Figma MCP tool name to call (e.g. 'get_design_context')"),
        args: z
          .record(z.unknown())
          .optional()
          .describe("Arguments to pass to the tool as a JSON object"),
      },
    },
    async ({ tool, args }) => {
      const toolResult = await callFigmaTool(tool, args ?? {}, config);
      return {
        content: [{ type: "text", text: JSON.stringify(toolResult, null, 2) }],
      };
    }
  );
}
