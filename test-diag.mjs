/**
 * Diagnostic test — verifies each upstream service independently before
 * calling scope_design_components.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, "dist", "cli.js");

const FIGMA_URL =
  "https://www.figma.com/design/SivCOGImwo5DdUOZ9aV7cB/ASHWIN-TECH-s-team-library?node-id=223-49&m=dev";

const transport = new StdioClientTransport({
  command: "node",
  args: [CLI_PATH],
  env: {
    ...process.env,
    FIGMA_MCP_URL: "http://127.0.0.1:3845/mcp",
    STORYBOOK_MCP_URL: "http://localhost:6006/mcp",
  },
});

const client = new Client({ name: "diag", version: "1.0.0" }, { capabilities: {} });

await client.connect(transport);
console.log("✓ Connected\n");

// ── 1. List Figma tools ───────────────────────────────────────────────────────
console.log("1. Listing Figma tools …");
try {
  const r = await client.callTool("list_figma_tools", {});
  const txt = r.content?.[0]?.text ?? "";
  console.log("   ✓ Figma tools:", txt.slice(0, 300));
} catch (e) {
  console.log("   ✗", e.message);
}

// ── 2. Call get_design_context ────────────────────────────────────────────────
console.log("\n2. Calling get_design_context on Figma …");
try {
  const r = await client.callTool("call_figma_tool", {
    toolName: "get_design_context",
    toolArgs: { nodeId: "223-49", fileKey: "SivCOGImwo5DdUOZ9aV7cB" },
  });
  const txt = r.content?.[0]?.text ?? "";
  console.log("   ✓ Design context received:", txt.slice(0, 400));
} catch (e) {
  console.log("   ✗", e.message);
}

// ── 3. List Storybook tools ───────────────────────────────────────────────────
console.log("\n3. Listing Storybook tools …");
try {
  const r = await client.callTool("list_storybook_tools", {});
  const txt = r.content?.[0]?.text ?? "";
  console.log("   ✓ Storybook tools:", txt.slice(0, 300));
} catch (e) {
  console.log("   ✗", e.message);
}

// ── 4. Call get_all_stories_metadata ─────────────────────────────────────────
console.log("\n4. Fetching Storybook stories …");
try {
  const r = await client.callTool("call_storybook_tool", {
    toolName: "get_all_stories_metadata",
    toolArgs: {},
  });
  const txt = r.content?.[0]?.text ?? "";
  const count = (txt.match(/"title"/g) ?? []).length;
  console.log(`   ✓ Stories metadata received (${count} title entries)`);
  console.log("   Sample:", txt.slice(0, 300));
} catch (e) {
  console.log("   ✗", e.message);
}

await client.close();
