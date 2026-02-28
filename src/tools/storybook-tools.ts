/**
 * Storybook proxy tool registration.
 *
 * Registers two MCP tools that proxy calls to the connected Storybook MCP server:
 *   `list_storybook_tools` — discover what tools the Storybook MCP exposes
 *   `call_storybook_tool`  — call any Storybook MCP tool by name with arguments
 *
 * These tools are useful for AI assistants that need to interact directly
 * with the Storybook MCP without going through the merged context tools.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { callStorybookTool, listStorybookTools } from "../storybook/client.js";
import type { Config } from "../config.js";

/**
 * Register Storybook proxy tools on the MCP server.
 *
 * @param server - The MCP server instance to register tools on
 * @param config - Server config with `storybookMcpUrl`
 */
export function registerStorybookTools(server: McpServer, config: Config): void {
  // ── list_storybook_tools ─────────────────────────────────────────────────────
  server.registerTool(
    "list_storybook_tools",
    {
      description:
        "List all tools available on the connected Storybook MCP server. " +
        "Use this first to discover what the Storybook MCP exposes, " +
        "then use call_storybook_tool to invoke them.",
      inputSchema: {},
    },
    async () => {
      const tools = await listStorybookTools(config);
      const responsePayload = {
        storybookMcpUrl: config.storybookMcpUrl,
        toolCount: tools.length,
        tools,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(responsePayload, null, 2) }],
      };
    }
  );

  // ── call_storybook_tool ──────────────────────────────────────────────────────
  server.registerTool(
    "call_storybook_tool",
    {
      description:
        "Call any tool on the connected Storybook MCP server and return its raw response. " +
        "Use list_storybook_tools first to see what tools are available.",
      inputSchema: {
        tool: z
          .string()
          .describe("The Storybook MCP tool name to call"),
        args: z
          .record(z.unknown())
          .optional()
          .describe("Arguments to pass to the tool as a JSON object"),
      },
    },
    async ({ tool, args }) => {
      const toolResult = await callStorybookTool(tool, args ?? {}, config);
      return {
        content: [{ type: "text", text: JSON.stringify(toolResult, null, 2) }],
      };
    }
  );
}
