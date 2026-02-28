/**
 * LangGraph state machine assembly for the design scoping agent.
 *
 * Graph topology:
 *
 *   START → ingest ──(ok)──→ match ──(ok)──→ verify ──(all available)──→ output_context → END
 *                  └─(stuck)→ stuck            └─(stuck)→ stuck  └─(gaps)──→ interact   → END
 *                                                                            └─(stuck)──→ stuck → END
 *
 * The `ingestNode`, `matchNode`, `verifyNode`, and `outputContextNode` / `interactNode`
 * are plain async functions; the graph wires them together and handles routing.
 *
 * The compiled graph is exported as `scopingGraph` and invoked by `scoping-tools.ts`.
 */
import { StateGraph, START, END } from "@langchain/langgraph";
import { ScopingState } from "./state.js";
import { ingestNode } from "./nodes/ingest.js";
import { matchNode } from "./nodes/match.js";
import { verifyNode } from "./nodes/verify.js";
import { interactNode } from "./nodes/interact.js";
import { outputContextNode } from "./nodes/output-context.js";
import { stuckNode } from "./nodes/stuck.js";
import { routeAfterIngest, routeAfterMatch, routeAfterVerify } from "./router.js";
import type { Config } from "../../config.js";
import type { ScopingStateType } from "./state.js";

/**
 * Wrap an async node function that requires a `Config` into the single-argument
 * signature that LangGraph expects: `(state) => Promise<Partial<state>>`.
 *
 * @param nodeFn - Node function that takes (state, config)
 * @param config - Server config object to close over
 * @returns A bound node function with signature `(state) => Promise<Partial<state>>`
 */
function bindConfig(
  nodeFn: (state: ScopingStateType, config: Config) => Promise<Partial<ScopingStateType>>,
  config: Config
): (state: ScopingStateType) => Promise<Partial<ScopingStateType>> {
  return (state) => nodeFn(state, config);
}

/**
 * Compile and return the scoping agent state graph for the given server config.
 *
 * The graph is compiled once per server start and reused across tool calls.
 *
 * @param config - Server config with Figma and Storybook MCP URLs
 * @returns Compiled LangGraph StateGraph ready to invoke
 */
export function buildScopingGraph(config: Config) {
  return new StateGraph(ScopingState)
    // ── Nodes ──────────────────────────────────────────────────────────────────
    .addNode("ingest",         bindConfig(ingestNode, config))
    .addNode("match",          bindConfig(matchNode,  config))
    .addNode("verify",         (state) => verifyNode(state))
    .addNode("interact",       (state) => interactNode(state))
    .addNode("output_context", (state) => outputContextNode(state))
    .addNode("stuck",          (state) => stuckNode(state))

    // ── Edges ───────────────────────────────────────────────────────────────────
    .addEdge(START, "ingest")

    .addConditionalEdges("ingest", routeAfterIngest, {
      match: "match",
      stuck: "stuck",
    })

    .addConditionalEdges("match", routeAfterMatch, {
      verify: "verify",
      stuck: "stuck",
    })

    .addConditionalEdges("verify", routeAfterVerify, {
      output_context: "output_context",
      interact:       "interact",
      stuck:          "stuck",
    })

    .addEdge("interact",        END)
    .addEdge("output_context",  END)
    .addEdge("stuck",           END)

    .compile();
}
