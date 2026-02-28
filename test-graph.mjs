/**
 * Direct graph test — invokes the LangGraph scoping agent without MCP overhead.
 * Tests the actual analysis pipeline against live Figma + Storybook.
 */
import { fileURLToPath } from "url";
import { dirname } from "path";
import { createRequire } from "module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Import the built CJS bundle directly
const { buildScopingGraph } = await import("./dist/index.js").catch(async () => {
  // fallback to CJS
  const mod = require("./dist/index.cjs");
  return mod;
});

const config = {
  storybookMcpUrl: "http://localhost:6006/mcp",
  figmaMcpUrl:     "http://127.0.0.1:3845/mcp",
};

const FIGMA_URL = "https://www.figma.com/design/SivCOGImwo5DdUOZ9aV7cB/ASHWIN-TECH-s-team-library?node-id=223-49&m=dev";

console.log("━".repeat(60));
console.log("  Direct graph test (no MCP protocol)");
console.log("━".repeat(60));
console.log(`  Figma URL : ${FIGMA_URL}`);
console.log();

const graph = buildScopingGraph(config);

const initialState = {
  figmaUrl:              FIGMA_URL,
  figmaFileKey:          "SivCOGImwo5DdUOZ9aV7cB",
  figmaNodeId:           "223-49",
  framework:             "react",
  resolution:            undefined,
  customStubPaths:       {},
  currentState:          "INGEST",
  stateReason:           "",
  figmaDesign:           null,
  figmaTokensRaw:        null,
  figmaScreenshot:       null,
  availableFigmaTools:   [],
  requiredComponents:    [],
  storybookInventory:    [],
  storybookMode:         "none",
  storybookStoryDetails: {},
  matchedComponents:     [],
  missingCount:          0,
  partialCount:          0,
  ingestRetries:         0,
  matchRetries:          0,
  fullPassCount:         0,
  finalResult:           null,
};

console.log("⏳ Running scoping graph …\n");

try {
  const finalState = await graph.invoke(initialState);
  const result = finalState.finalResult;

  if (!result) {
    console.log("✗ No final result. Last state:", finalState.currentState);
    console.log("  Reason:", finalState.stateReason);
    process.exit(1);
  }

  console.log("━".repeat(60));
  console.log("  RESULT");
  console.log("━".repeat(60));
  console.log(`  State : ${result.state}`);
  console.log(`  Reason: ${result.stateReason}\n`);

  if (result.inventory?.length) {
    console.log("  Component inventory:");
    for (const row of result.inventory) {
      const status = row.status.padEnd(9);
      console.log(`    ${String(row.index).padStart(2)}. [${status}] ${row.name} — ${row.estimateHours}`);
    }
  }

  if (result.missingComponents?.length) {
    console.log(`\n  Missing (${result.missingComponents.length}):`);
    for (const c of result.missingComponents) {
      console.log(`    • ${c.name}`);
    }
  }

  if (result.partialComponents?.length) {
    console.log(`\n  Partial (${result.partialComponents.length}):`);
    for (const c of result.partialComponents) {
      console.log(`    • ${c.name}`);
    }
  }

  if (result.totalEstimate) {
    console.log(`\n  Total estimate: ${result.totalEstimate.display}`);
  }

  if (result.state === "INTERACT") {
    console.log(`\n  ❓ ${result.question}`);
  }

  if (result.state === "OUTPUT_CONTEXT" && result.copyBelowBlock) {
    console.log("\n  ✓ copyBelowBlock ready (first 600 chars):");
    console.log("  " + result.copyBelowBlock.slice(0, 600).replace(/\n/g, "\n  "));
  }

  if (finalState.figmaScreenshot) {
    console.log(`\n  📸 Screenshot: ${Math.round(finalState.figmaScreenshot.length * 0.75 / 1024)}KB PNG`);
  }

  console.log("\n" + "━".repeat(60));
  console.log("  ✓ Test PASSED");

} catch (err) {
  console.error("✗ Graph failed:", err.message);
  if (err.stack) console.error(err.stack.split("\n").slice(1, 4).join("\n"));
  process.exit(1);
}
