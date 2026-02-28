/**
 * Built-in fallback Storybook MCP server.
 * Used when no external Storybook MCP is running.
 * Scans for .stories.* files in the current working directory
 * and serves their metadata via an in-process MCP server.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import path from "path";
import { scanStories } from "./scanner.js";
import { parseStoryFile } from "./parser.js";

// The built-in server scans from CWD + the package's own stories/ directory
const BUILTIN_STORIES_DIRS = [
  process.cwd(),
  path.resolve(new URL("../../../stories", import.meta.url).pathname),
];

export async function createBuiltinStorybookClient(): Promise<Client> {
  const server = new McpServer({
    name: "storybook-figma-mcp-builtin",
    version: "0.4.0",
  });

  // Collect all stories from CWD and built-in stories/ dir
  async function getAllStories() {
    const results = await Promise.allSettled(
      BUILTIN_STORIES_DIRS.map((dir) => scanStories(dir))
    );
    return results
      .filter((r) => r.status === "fulfilled")
      .flatMap((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof scanStories>>>).value);
  }

  server.registerTool(
    "get_stories",
    {
      description: "List all Storybook story files discovered in the project",
      inputSchema: {},
    },
    async () => {
      const stories = await getAllStories();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              stories.map((s) => ({
                id: s.relativePath.replace(/\.stories\.[^.]+$/, "").replace(/[/\\]/g, "-").toLowerCase(),
                title: s.title,
                componentName: s.componentName,
                path: s.path,
                relativePath: s.relativePath,
              })),
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_story",
    {
      description: "Get full metadata for a specific story file: argTypes, defaultArgs, variants",
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe("Absolute or relative path to the story file"),
        componentName: z
          .string()
          .optional()
          .describe("Component name to look up (e.g. 'Button')"),
        title: z
          .string()
          .optional()
          .describe("Story title to look up (e.g. 'Components/Button')"),
      },
    },
    async ({ path: storyPath, componentName, title }) => {
      let resolvedPath = storyPath;

      if (!resolvedPath) {
        const stories = await getAllStories();
        const match = stories.find(
          (s) =>
            (componentName && s.componentName.toLowerCase() === componentName.toLowerCase()) ||
            (title && s.title.toLowerCase() === title.toLowerCase())
        );
        if (!match) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `No story found for ${componentName ?? title}. Use get_stories to list available stories.`,
              },
            ],
          };
        }
        resolvedPath = match.path;
      }

      const metadata = await parseStoryFile(resolvedPath);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(metadata, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_all_stories_metadata",
    {
      description: "Get full metadata (argTypes, variants, defaultArgs) for ALL discovered story files at once",
      inputSchema: {},
    },
    async () => {
      const stories = await getAllStories();
      const metadata = await Promise.allSettled(
        stories.map((s) => parseStoryFile(s.path))
      );
      const results = metadata
        .filter((r) => r.status === "fulfilled")
        .map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof parseStoryFile>>>).value);
      return {
        content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
      };
    }
  );

  // Wire server ↔ client via InMemoryTransport (no HTTP needed)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);

  const client = new Client(
    { name: "storybook-figma-mcp", version: "0.4.0" },
    { capabilities: {} }
  );
  await client.connect(clientTransport);

  return client;
}
