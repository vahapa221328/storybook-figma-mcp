/**
 * Figma MCP client — direct HTTP implementation.
 *
 * Bypasses the MCP SDK transport layer to speak directly to the Figma Desktop
 * MCP server via HTTP. This avoids Node.js 24 streaming compatibility issues
 * with SSEClientTransport and StreamableHTTPClientTransport.
 *
 * Protocol:
 *   Figma Desktop /mcp  — streamable HTTP (POST → SSE response, mcp-session-id header)
 *   Figma Desktop /sse  — older SSE transport (GET /sse → POST /messages?sessionId=...)
 *
 * We auto-detect based on the configured URL path.
 *
 * Exported:
 *   callFigmaTool  — call any Figma MCP tool by name
 *   listFigmaTools — list all available Figma MCP tools
 *   closeFigmaClient — no-op (stateless client)
 */
import http from "http";
import https from "https";
import type { Config } from "../config.js";

const LOG_TAG = "[figma-client]";

/** Timeout for each individual Figma MCP HTTP request (ms) */
const REQUEST_TIMEOUT_MS = 20_000;

// ── JSON-RPC helpers ────────────────────────────────────────────────────────

let _nextId = 1;
function nextId(): number { return _nextId++; }

function jsonrpc(method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id: nextId(), method, params });
}

// ── SSE event parser ────────────────────────────────────────────────────────

/**
 * Parse the first `data:` line from an SSE text block.
 * Returns the parsed JSON object or null.
 */
function parseFirstSseData(raw: string): unknown {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:")) {
      const json = trimmed.slice("data:".length).trim();
      try { return JSON.parse(json); } catch { /* skip */ }
    }
  }
  return null;
}

// ── Core HTTP helpers ───────────────────────────────────────────────────────

function makeRequest(
  url: URL,
  body: string,
  extraHeaders: Record<string, string> = {}
): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const buf = Buffer.from(body, "utf8");

    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + (url.search || ""),
        method: "POST",
        headers: {
          "Content-Type":   "application/json",
          "Content-Length": buf.length,
          "Accept":         "application/json, text/event-stream",
          ...extraHeaders,
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === "string") headers[k.toLowerCase()] = v;
          else if (Array.isArray(v)) headers[k.toLowerCase()] = v[0] ?? "";
        }
        let data = "";
        res.on("data", (chunk) => { data += chunk.toString(); });
        res.on("end",  () => resolve({ statusCode: res.statusCode ?? 0, headers, body: data }));
        res.on("error", reject);
      }
    );

    req.on("error",   reject);
    req.on("timeout", () => { req.destroy(); reject(new Error(`Figma HTTP request timed out after ${REQUEST_TIMEOUT_MS}ms`)); });
    req.write(buf);
    req.end();
  });
}

// ── Streamable HTTP transport (/mcp endpoint) ───────────────────────────────

/**
 * Shared session ID once initialized. Resets when config changes.
 */
let _sessionId: string | null = null;
let _activeConfig: Config | null = null;
let _mcpUrl: URL | null = null;
let _extraHeaders: Record<string, string> = {};

function configChanged(config: Config): boolean {
  return _activeConfig !== config;
}

function resetSession(): void {
  _sessionId = null;
  _activeConfig = null;
  _mcpUrl = null;
  _extraHeaders = {};
}

async function ensureInitialized(config: Config): Promise<void> {
  if (!configChanged(config) && _sessionId) return;

  if (configChanged(config)) resetSession();

  _activeConfig = config;
  _mcpUrl = new URL(config.figmaMcpUrl);
  _extraHeaders = config.figmaApiKey
    ? { "Authorization": `Bearer ${config.figmaApiKey}` }
    : {};

  process.stderr.write(`${LOG_TAG} Initializing Figma MCP at ${config.figmaMcpUrl}\n`);

  const initBody = jsonrpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "storybook-figma-mcp", version: "1.0.0" },
  });

  const res = await makeRequest(_mcpUrl, initBody, _extraHeaders);

  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Figma MCP initialize failed: HTTP ${res.statusCode}\n${res.body.slice(0, 200)}`);
  }

  // Extract session ID from header (streamable HTTP protocol)
  const sid = res.headers["mcp-session-id"];
  if (sid) {
    _sessionId = sid;
    process.stderr.write(`${LOG_TAG} ✓ Figma MCP session: ${_sessionId}\n`);
  } else {
    // No session ID header — stateless mode (each request is self-contained)
    _sessionId = "__stateless__";
    process.stderr.write(`${LOG_TAG} ✓ Figma MCP connected (stateless mode)\n`);
  }
}

async function figmaPost(method: string, params: unknown, config: Config): Promise<unknown> {
  await ensureInitialized(config);

  const url = _mcpUrl!;
  const headers: Record<string, string> = { ..._extraHeaders };
  if (_sessionId && _sessionId !== "__stateless__") {
    headers["mcp-session-id"] = _sessionId;
  }

  const body = jsonrpc(method, params);
  const res  = await makeRequest(url, body, headers);

  if (res.statusCode < 200 || res.statusCode >= 300) {
    // Session might have expired — reset and throw
    _sessionId = null;
    throw new Error(`Figma MCP ${method} failed: HTTP ${res.statusCode}\n${res.body.slice(0, 300)}`);
  }

  const parsed = parseFirstSseData(res.body) as Record<string, unknown> | null;
  if (!parsed) {
    throw new Error(`Figma MCP ${method}: no parseable SSE data in response\n${res.body.slice(0, 300)}`);
  }

  if (parsed.error) {
    throw new Error(`Figma MCP ${method} error: ${JSON.stringify(parsed.error)}`);
  }

  return parsed.result;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Call any Figma MCP tool by name and return its result.
 *
 * @param toolName - Name of the Figma MCP tool (e.g. "get_design_context")
 * @param params   - Tool arguments
 * @param config   - Server config
 */
export async function callFigmaTool(
  toolName: string,
  params: Record<string, unknown>,
  config: Config
): Promise<unknown> {
  process.stderr.write(`${LOG_TAG} → ${toolName}(${JSON.stringify(params).slice(0, 80)})\n`);
  return figmaPost("tools/call", { name: toolName, arguments: params }, config);
}

/**
 * List all tools available on the Figma MCP server.
 *
 * @param config - Server config
 */
export async function listFigmaTools(
  config: Config
): Promise<Array<{ name: string; description?: string }>> {
  const result = await figmaPost("tools/list", {}, config) as { tools?: Array<{ name: string; description?: string }> };
  return result.tools ?? [];
}

/**
 * Reset the session (used when the server restarts or config changes).
 * Safe to call at any time.
 */
export async function closeFigmaClient(): Promise<void> {
  resetSession();
}
