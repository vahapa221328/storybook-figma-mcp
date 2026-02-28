/**
 * Local integration test for scope_design_components.
 *
 * Spawns the MCP server, connects via stdio, and calls the tool
 * with the provided Figma URL.
 *
 * Usage:
 *   node test-local.mjs [figma-url]
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, "dist", "cli.js");

const FIGMA_URL =
  process.argv[2] ??
  "https://www.figma.com/design/SivCOGImwo5DdUOZ9aV7cB/ASHWIN-TECH-s-team-library?node-id=223-49&m=dev";

const FRAMEWORK = process.argv[3] ?? "react";

console.log("━".repeat(60));
console.log("  storybook-figma-mcp  LOCAL TEST");
console.log("━".repeat(60));
console.log(`  Figma URL : ${FIGMA_URL}`);
console.log(`  Framework : ${FRAMEWORK}`);
console.log(`  Server    : ${CLI_PATH}`);
console.log("━".repeat(60));
console.log();

// ── Spawn MCP server + connect ───────────────────────────────────────────────

const transport = new StdioClientTransport({
  command: "node",
  args: [CLI_PATH],
  env: {
    ...process.env,
    FIGMA_MCP_URL: "http://127.0.0.1:3845/mcp",
    STORYBOOK_MCP_URL: "http://localhost:6006/mcp",
  },
});

const client = new Client(
  { name: "test-client", version: "1.0.0" },
  { capabilities: {} }
);

try {
  await client.connect(transport);
  console.log("✓ Connected to MCP server\n");
} catch (err) {
  console.error("✗ Failed to connect to MCP server:", err.message);
  process.exit(1);
}

// ── List available tools ─────────────────────────────────────────────────────

const { tools } = await client.listTools();
const toolNames = tools.map((t) => t.name);
console.log(`✓ Tools available (${toolNames.length}): ${toolNames.join(", ")}\n`);

if (!toolNames.includes("scope_design_components")) {
  console.error("✗ scope_design_components tool not found!");
  await client.close();
  process.exit(1);
}

// ── Call scope_design_components ─────────────────────────────────────────────

console.log("⏳ Calling scope_design_components …");
console.log("   (fetching Figma design tree + Storybook inventory)\n");

let result;
try {
  result = await client.callTool(
    "scope_design_components",
    { figmaUrl: FIGMA_URL, framework: FRAMEWORK },
    { timeout: 120_000 }   // 2 min — Figma Desktop can be slow on first call
  );
} catch (err) {
  console.error("✗ Tool call failed:", err.message);
  await client.close();
  process.exit(1);
}

// ── Print result ──────────────────────────────────────────────────────────────

console.log("━".repeat(60));
console.log("  RESULT");
console.log("━".repeat(60));

for (const item of result.content ?? []) {
  if (item.type === "text") {
    try {
      const parsed = JSON.parse(item.text);
      const state = parsed.state ?? "unknown";

      console.log(`\n  State: ${state}`);
      console.log(`  Reason: ${parsed.stateReason ?? ""}\n`);

      if (parsed.inventory?.length) {
        console.log("  Component inventory:");
        for (const row of parsed.inventory) {
          const status = row.status.padEnd(9);
          console.log(`    ${String(row.index).padStart(2)}. [${status}] ${row.name} — ${row.estimateHours}`);
        }
      }

      if (parsed.missingComponents?.length) {
        console.log(`\n  Missing (${parsed.missingComponents.length}):`);
        for (const c of parsed.missingComponents) {
          console.log(`    • ${c.name} — ${c.purpose}`);
        }
      }

      if (parsed.partialComponents?.length) {
        console.log(`\n  Partial (${parsed.partialComponents.length}):`);
        for (const c of parsed.partialComponents) {
          console.log(`    • ${c.name} — ${c.gapDescription}`);
        }
      }

      if (state === "INTERACT") {
        console.log(`\n  ❓ ${parsed.question}`);
        console.log("\n  Resolution options:");
        for (const opt of parsed.resolutionOptions ?? []) {
          console.log(`    • ${opt.key}: ${opt.description}`);
        }
        console.log(`\n  ${parsed.callAgainWith}`);
      }

      if (state === "OUTPUT_CONTEXT" && parsed.copyBelowBlock) {
        console.log("\n  ✓ copyBelowBlock ready (first 500 chars):");
        console.log("  " + parsed.copyBelowBlock.slice(0, 500).replace(/\n/g, "\n  "));
      }

      if (state === "STUCK") {
        console.log(`\n  ✗ Stuck: ${parsed.blockedOn}`);
        console.log(`  Question: ${parsed.question}`);
      }

      if (parsed.totalEstimate) {
        console.log(`\n  Total estimate: ${parsed.totalEstimate.display}`);
      }

    } catch {
      console.log(item.text.slice(0, 2000));
    }
  } else if (item.type === "image") {
    console.log(`\n  📸 Screenshot included (${Math.round(item.data.length * 0.75 / 1024)}KB PNG)`);
  }
}

console.log("\n" + "━".repeat(60));

await client.close();
