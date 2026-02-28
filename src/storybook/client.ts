/**
 * Storybook MCP client.
 *
 * Manages a singleton MCP `Client` connection to the Storybook MCP server.
 * If the external Storybook MCP server is not running, automatically falls
 * back to the built-in server that reads local `.stories.*` files.
 *
 * Exported functions:
 *   getStorybookClient  — get (or create) the active client + mode
 *   callStorybookTool   — call any Storybook MCP tool by name
 *   listStorybookTools  — list all tools on the connected server
 *   closeStorybookClient — gracefully close the connection
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createBuiltinStorybookClient } from "./builtin-server.js";
import type { Config } from "../config.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[storybook-figma-mcp]";

/** Timeout for the Storybook MCP reachability probe (milliseconds) */
const PROBE_TIMEOUT_MS = 2000;

/** Maximum time to wait for any Storybook MCP tool call (milliseconds) */
const STORYBOOK_TOOL_TIMEOUT_MS = 15_000;

/**
 * Race a promise against a timeout, rejecting if it takes too long.
 *
 * @param promise  - The promise to wrap
 * @param ms       - Timeout in milliseconds
 * @param toolName - Tool name for the error message
 */
function withTimeout<T>(promise: Promise<T>, ms: number, toolName: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Storybook tool "${toolName}" timed out after ${ms}ms — is Storybook running?`)),
        ms
      )
    ),
  ]);
}

/** MCP initialize request used for the reachability probe */
const PROBE_INITIALIZE_REQUEST = {
  jsonrpc: "2.0",
  method: "initialize",
  id: 1,
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "storybook-figma-mcp-probe", version: "0.5.0" },
  },
};

// ── Singleton state ─────────────────────────────────────────────────────────────

/** The active Storybook MCP client (null when not yet connected) */
let storybookClient: Client | null = null;

/** Whether the active client is the built-in fallback */
let usingBuiltin = false;

// ── Connection helpers ──────────────────────────────────────────────────────────

/**
 * Probe whether a Storybook MCP server is reachable at the given URL.
 *
 * Sends a lightweight `initialize` JSON-RPC request and checks for a 200 response.
 *
 * @param storybookMcpUrl - Full URL of the Storybook MCP endpoint
 * @returns `true` if the server responded successfully, `false` otherwise
 */
async function isStorybookMcpReachable(storybookMcpUrl: string): Promise<boolean> {
  try {
    const response = await fetch(storybookMcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(PROBE_INITIALIZE_REQUEST),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.ok || response.status === 200;
  } catch {
    return false;
  }
}

/**
 * Connect to the external Storybook MCP server via HTTP streaming transport.
 *
 * @param storybookMcpUrl - Full URL of the Storybook MCP endpoint
 * @returns Connected MCP client
 * @throws If the connection fails
 */
async function connectToExternalStorybook(storybookMcpUrl: string): Promise<Client> {
  const client = new Client(
    { name: "storybook-figma-mcp", version: "0.5.0" },
    { capabilities: {} }
  );
  const transport = new StreamableHTTPClientTransport(new URL(storybookMcpUrl));
  await client.connect(transport);
  return client;
}

// ── Public API ──────────────────────────────────────────────────────────────────

/**
 * Get (or create) the singleton Storybook MCP client.
 *
 * On first call, probes the external Storybook MCP.  If reachable, connects
 * to it.  Otherwise, starts the built-in fallback server.
 *
 * @param config - Server config with `storybookMcpUrl`
 * @returns Object with `client` and `usingBuiltin` flag
 */
export async function getStorybookClient(
  config: Config
): Promise<{ client: Client; usingBuiltin: boolean }> {
  if (storybookClient) return { client: storybookClient, usingBuiltin };

  const isReachable = await isStorybookMcpReachable(config.storybookMcpUrl);

  if (isReachable) {
    process.stderr.write(
      `${LOG_TAG} ✓ Connected to Storybook MCP at ${config.storybookMcpUrl}\n`
    );
    storybookClient = await connectToExternalStorybook(config.storybookMcpUrl);
    usingBuiltin = false;
  } else {
    process.stderr.write(
      `${LOG_TAG} ⚠ No Storybook MCP at ${config.storybookMcpUrl}\n` +
      `${LOG_TAG}   Starting built-in fallback (reads local .stories.* files)\n` +
      `${LOG_TAG}   To use your own Storybook, run it with MCP enabled\n`
    );
    storybookClient = await createBuiltinStorybookClient();
    usingBuiltin = true;
  }

  return { client: storybookClient, usingBuiltin };
}

/**
 * Call any Storybook MCP tool and return the raw response.
 *
 * @param toolName - Name of the Storybook MCP tool to call
 * @param params   - Tool arguments as a plain object
 * @param config   - Server config with `storybookMcpUrl`
 * @returns Raw tool result (shape varies by tool)
 * @throws If the Storybook MCP connection fails or the tool call errors
 */
export async function callStorybookTool(
  toolName: string,
  params: Record<string, unknown>,
  config: Config
): Promise<unknown> {
  const { client } = await getStorybookClient(config);
  process.stderr.write(`${LOG_TAG} → Storybook: ${toolName}(${JSON.stringify(params).slice(0, 120)})\n`);
  return withTimeout(
    client.callTool({ name: toolName, arguments: params }),
    STORYBOOK_TOOL_TIMEOUT_MS,
    toolName
  );
}

/**
 * List all tools available on the connected Storybook MCP server.
 *
 * @param config - Server config with `storybookMcpUrl`
 * @returns Array of tool descriptors with name and optional description
 */
export async function listStorybookTools(
  config: Config
): Promise<Array<{ name: string; description?: string }>> {
  const { client } = await getStorybookClient(config);
  const result = await client.listTools();
  return result.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
  }));
}

/**
 * Gracefully close the Storybook MCP connection and reset singleton state.
 */
export async function closeStorybookClient(): Promise<void> {
  if (storybookClient) {
    await storybookClient.close();
    storybookClient = null;
  }
}
