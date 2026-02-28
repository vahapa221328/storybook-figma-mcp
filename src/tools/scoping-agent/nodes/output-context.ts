/**
 * OUTPUT_CONTEXT node — terminal node when the build is fully scoped.
 *
 * Triggered when:
 *   (a) All components are already Available in Storybook, OR
 *   (b) The developer provided a `resolution` param on the second call
 *
 * Builds a `ScopedBuildSpec` that contains:
 *   - Full component inventory with estimates and notes
 *   - Recommended build order (leaf components first)
 *   - Available component context (story paths, key props, variants)
 *   - Design token summary from Figma variables
 *   - A complete `copyBelowBlock` markdown for pasting into Cursor / any LLM
 *   - Stub warnings if resolution = 'stubs'
 */
import { parseTokens } from "../../../figma/tokens.js";
import { estimateComponent, getEstimateHours, sumEstimates } from "../estimator.js";
import type {
  ScopedBuildSpec,
  ComponentInventoryRow,
  AvailableComponentContext,
  DesignTokenSummary,
  MatchedComponent,
  EstimateRange,
} from "../../scoping-types.js";
import type { ScopingStateType } from "../state.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:output-context]";

// ── Inventory builders ─────────────────────────────────────────────────────────

/**
 * Convert a matched component to a display row, applying the resolution
 * to re-classify missing/partial components appropriately.
 *
 * @param component  - Matched component with status
 * @param index      - 1-based row number
 * @param resolution - Developer's resolution decision (or undefined)
 * @param customStubPaths - Custom stub file paths by component name
 * @returns ComponentInventoryRow ready for output
 */
function buildInventoryRow(
  component: MatchedComponent,
  index: number,
  resolution: string | undefined,
  customStubPaths: Record<string, string>
): ComponentInventoryRow {
  const estimate = estimateComponent(component);
  const hours = getEstimateHours(estimate);

  const notes = buildNotes(component, resolution, customStubPaths);

  return {
    index,
    name: component.name,
    rawName: component.rawName,
    role: inferRole(component),
    status: component.status,
    estimate,
    estimateHours: hours.display,
    deps: [],
    notes,
  };
}

/**
 * Build the notes string for an inventory row based on resolution.
 *
 * @param component       - Matched component
 * @param resolution      - Developer's resolution choice
 * @param customStubPaths - Custom stub paths by name
 */
function buildNotes(
  component: MatchedComponent,
  resolution: string | undefined,
  customStubPaths: Record<string, string>
): string {
  // Build the base note from availability
  let base = "";
  if (component.status === "Available") {
    if (component.codeConnectRef) base = `Code Connect: ${component.codeConnectRef}`;
    else if (component.storyPath) base = `Storybook: ${component.storyPath}`;
    else base = "Available in Storybook";
  } else if (resolution === "stubs") {
    const stubPath = customStubPaths[component.name] ?? `./stubs/${component.name}.tsx`;
    base = `Stub: ${stubPath}`;
  } else if (resolution === "reduce_scope") {
    return "Excluded from scope";
  } else {
    base = "Build in library";
  }

  // Append real Figma usage data if available
  const parts: string[] = [base];
  if (component.instanceCount && component.instanceCount > 1) {
    parts.push(`×${component.instanceCount} in design`);
  }
  const uniqueVariants = [...new Set(component.variantsUsed ?? [])];
  if (uniqueVariants.length > 0) {
    parts.push(`[${uniqueVariants.join(", ")}]`);
  }

  return parts.join(" — ");
}

/** Infer a role label from the Figma node type */
function inferRole(component: MatchedComponent): string {
  const type = component.figmaType ?? "";
  if (type === "COMPONENT_SET") return "Component variant set";
  if (type === "COMPONENT") return "Reusable component";
  if (type === "INSTANCE") return "Component instance";
  if (type === "FRAME") return "Layout frame";
  return "UI element";
}

// ── Build order ────────────────────────────────────────────────────────────────

/**
 * Determine a recommended build order: available first (least effort),
 * then partial, then missing (most effort).
 *
 * @param components - Matched components with statuses
 * @param resolution - Developer resolution (excluded components if 'reduce_scope')
 * @returns Array of component names in recommended build order
 */
function buildOrderOfWork(
  components: MatchedComponent[],
  resolution: string | undefined
): string[] {
  const filtered = resolution === "reduce_scope"
    ? components.filter((c) => c.status !== "Missing")
    : components;

  const available = filtered.filter((c) => c.status === "Available").map((c) => c.name);
  const partial = filtered.filter((c) => c.status === "Partial").map((c) => c.name);
  const missing = filtered.filter((c) => c.status === "Missing").map((c) => c.name);

  return [...available, ...partial, ...missing];
}

// ── Available component context ────────────────────────────────────────────────

/**
 * Build context summaries for available Storybook components.
 *
 * Uses real argTypes and story variants from Storybook when available.
 * Falls back to name-based heuristics only when story metadata is absent.
 *
 * @param components    - Available/Partial matched components
 * @param storyDetails  - Rich story metadata from MATCH node (may be empty)
 * @returns Array of available component context summaries with real docs
 */
function buildAvailableContext(
  components: MatchedComponent[],
  storyDetails: Record<string, { keyProps: string[]; propOptions: Record<string, string[]>; variants: string[] }>
): AvailableComponentContext[] {
  return components
    .filter((c) => c.status === "Available" || c.status === "Partial")
    .map((c) => {
      const detail = storyDetails[c.name];
      return {
        name: c.name,
        storyPath: c.storyPath ?? c.name,
        // Real documented props from Storybook argTypes — not guesses
        keyProps: detail?.keyProps.length ? detail.keyProps : inferKeyProps(c.name),
        // Real story variant names from Storybook — not guesses
        variants: detail?.variants.length ? detail.variants : inferVariants(c.name),
        // Real Figma usage data from the design (from mainComponent + componentProperties)
        instanceCount: c.instanceCount,
        figmaVariantsUsed: c.variantsUsed?.length
          ? [...new Set(c.variantsUsed)]
          : undefined,
      };
    });
}

/** Fallback: infer key prop names from component name when no story docs exist */
function inferKeyProps(name: string): string[] {
  const lower = name.toLowerCase();
  if (lower.includes("button")) return ["label", "variant", "disabled", "onClick"];
  if (lower.includes("input")) return ["value", "placeholder", "onChange", "error"];
  if (lower.includes("card")) return ["title", "children", "className"];
  if (lower.includes("modal")) return ["open", "onClose", "title", "children"];
  if (lower.includes("table")) return ["data", "columns", "onSort"];
  if (lower.includes("badge")) return ["label", "variant"];
  return ["children", "className"];
}

/** Fallback: infer variants from component name when no story docs exist */
function inferVariants(name: string): string[] {
  const lower = name.toLowerCase();
  if (lower.includes("button")) return ["primary", "secondary", "ghost", "destructive"];
  if (lower.includes("badge")) return ["default", "success", "warning", "error"];
  if (lower.includes("input")) return ["default", "error", "disabled"];
  return [];
}

// ── Design tokens ──────────────────────────────────────────────────────────────

/**
 * Unwrap the MCP content wrapper from a Figma tool response.
 *
 * Figma MCP returns: `{ content: [{ type: "text", text: "{...JSON...}" }] }`
 * `parseTokens` expects the inner JSON object `{ variables: [...] }`.
 * Without unwrapping, tokens are always empty because the wrapper has no `variables` field.
 *
 * @param raw - Raw value from callFigmaTool, may or may not be wrapped
 * @returns Unwrapped inner object, or the original value if not wrapped
 */
function unwrapTokensMcpResponse(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;

  if (Array.isArray(obj.content)) {
    const textPart = (obj.content as Array<{ type?: string; text?: string }>)
      .find((item) => item?.type === "text" && typeof item?.text === "string");
    if (textPart?.text) {
      try {
        return JSON.parse(textPart.text);
      } catch {
        // Content is not JSON — return as-is
      }
    }
  }

  return raw;
}

/**
 * Parse and summarise design tokens from the raw Figma variables response.
 *
 * Handles the MCP content wrapper that Figma returns — unwraps it before
 * passing to `parseTokens`. Returns empty arrays on any parse failure.
 *
 * @param figmaTokensRaw - Raw value from `callFigmaTool("get_variable_defs", ...)`
 * @returns DesignTokenSummary or empty summary if tokens not available
 */
function buildDesignTokenSummary(figmaTokensRaw: unknown): DesignTokenSummary {
  if (!figmaTokensRaw) {
    return { colors: [], spacing: [], typography: [] };
  }

  try {
    const unwrapped = unwrapTokensMcpResponse(figmaTokensRaw);
    const tokens = parseTokens(unwrapped);

    process.stderr.write(
      `${LOG_TAG} Tokens: ${tokens.colors.length} colors, ${tokens.spacing.length} spacing, ` +
      `${tokens.typography.length} typography\n`
    );

    return {
      colors: tokens.colors.map((c) => ({ name: c.name, value: c.value })),
      spacing: tokens.spacing.map((s) => ({ name: s.name, value: s.value, unit: s.unit })),
      typography: tokens.typography.map((t) => ({
        name: t.name,
        value: [
          t.fontFamily ? `font-family: ${t.fontFamily}` : "",
          t.fontSize ? `font-size: ${t.fontSize}` : "",
          t.fontWeight ? `font-weight: ${t.fontWeight}` : "",
        ].filter(Boolean).join(", "),
      })),
    };
  } catch (error) {
    process.stderr.write(`${LOG_TAG} Design token parsing failed (non-fatal): ${error}\n`);
    return { colors: [], spacing: [], typography: [] };
  }
}

// ── Copy block ─────────────────────────────────────────────────────────────────

/**
 * Build the full markdown block for pasting into Cursor or any LLM.
 *
 * @param inventory        - Full component inventory
 * @param orderOfWork      - Recommended build order
 * @param availableContext - Available component summaries
 * @param storyDetails     - Rich story metadata for prop option display
 * @param tokens           - Design token summary
 * @param framework        - Target framework
 * @param resolution       - Developer resolution (for stub notes)
 * @param stubWarnings     - Any stub-related warnings
 * @returns Multi-line markdown string
 */
function buildCopyBelowBlock(
  inventory: ComponentInventoryRow[],
  orderOfWork: string[],
  availableContext: AvailableComponentContext[],
  storyDetails: Record<string, { propOptions?: Record<string, string[]> }>,
  tokens: DesignTokenSummary,
  framework: string,
  resolution: string | undefined,
  stubWarnings: string[]
): string {
  const lines: string[] = [
    "<!-- ✂️ COPY BELOW INTO CURSOR / YOUR AI CODING TOOL ✂️ -->",
    "",
    `## Design Scope — Framework: ${framework}`,
    "",
    "### Component Inventory",
    "",
    "| # | Component | Status | Estimate | Notes |",
    "|---|-----------|--------|----------|-------|",
    ...inventory.map((row) =>
      `| ${row.index} | \`${row.name}\` | ${row.status} | ${row.estimateHours} | ${row.notes} |`
    ),
    "",
    "### Build Order",
    "",
    ...orderOfWork.map((name, i) => `${i + 1}. \`${name}\``),
    "",
  ];

  if (availableContext.length > 0) {
    lines.push("### Available Components — Import & Use Directly", "");
    for (const ctx of availableContext) {
      const detail = (storyDetails as Record<string, { propOptions?: Record<string, string[]> }>)[ctx.name];
      lines.push(`**\`${ctx.name}\`** — Storybook: \`${ctx.storyPath}\``);
      if (ctx.keyProps.length > 0) {
        lines.push(`- Props: ${ctx.keyProps.map((p) => {
          const opts = detail?.propOptions?.[p];
          return opts?.length ? `\`${p}\` (${opts.map(o => `"${o}"`).join(" | ")})` : `\`${p}\``;
        }).join(", ")}`);
      }
      if (ctx.variants.length > 0) {
        lines.push(`- Stories: ${ctx.variants.map(v => `\`${v}\``).join(", ")}`);
      }
      // Show what the Figma design actually uses for this component
      if (ctx.instanceCount) {
        const usageNote = ctx.figmaVariantsUsed?.length
          ? `${ctx.instanceCount} instance(s) — ${ctx.figmaVariantsUsed.join(", ")}`
          : `${ctx.instanceCount} instance(s)`;
        lines.push(`- Figma usage: ${usageNote}`);
      }
      lines.push("");
    }
  }

  if (tokens.colors.length > 0) {
    lines.push("### Design Tokens — Colors", "");
    lines.push(...tokens.colors.map((c) => `- \`${c.name}\`: ${c.value}`));
    lines.push("");
  }

  if (tokens.spacing.length > 0) {
    lines.push("### Design Tokens — Spacing", "");
    lines.push(...tokens.spacing.map((s) => `- \`${s.name}\`: ${s.value}${s.unit ?? ""}`));
    lines.push("");
  }

  if (stubWarnings.length > 0) {
    lines.push("### ⚠️ Stub Warnings", "");
    lines.push(...stubWarnings.map((w) => `- ${w}`));
    lines.push("");
  }

  if (resolution) {
    lines.push(`### Resolution Applied: \`${resolution}\``, "");
    lines.push(resolutionNote(resolution));
    lines.push("");
  }

  lines.push("<!-- END OF SCOPE BLOCK -->");
  return lines.filter((line) => line !== undefined).join("\n");
}

/** Return a human-readable note for the applied resolution */
function resolutionNote(resolution: string): string {
  if (resolution === "build_in_library") {
    return "Missing components should be built as Storybook stories before implementing this feature.";
  }
  if (resolution === "stubs") {
    return "Missing components have stub implementations. Replace with real components when ready.";
  }
  if (resolution === "reduce_scope") {
    return "Scope was reduced to only include components that already exist in Storybook.";
  }
  return "";
}

// ── Stub warnings ──────────────────────────────────────────────────────────────

/**
 * Generate warnings for missing components when resolution = 'stubs'.
 *
 * @param components      - All matched components
 * @param customStubPaths - Custom stub paths by name
 * @returns Array of warning strings
 */
function buildStubWarnings(
  components: MatchedComponent[],
  customStubPaths: Record<string, string>
): string[] {
  return components
    .filter((c) => c.status === "Missing" || c.status === "Partial")
    .map((c) => {
      const stubPath = customStubPaths[c.name] ?? `./stubs/${c.name}.tsx`;
      return `\`${c.name}\` uses a stub at \`${stubPath}\` — replace before production`;
    });
}

// ── OUTPUT_CONTEXT node ────────────────────────────────────────────────────────

/**
 * Execute the OUTPUT_CONTEXT phase of the scoping pipeline.
 *
 * Assembles the full ScopedBuildSpec and the copy-paste block.
 *
 * @param state - Current scoping agent state
 * @returns Partial state update with finalResult set to a ScopedBuildSpec
 */
export function outputContextNode(
  state: ScopingStateType
): Partial<ScopingStateType> {
  process.stderr.write(`${LOG_TAG} Building OUTPUT_CONTEXT result\n`);

  const matchedComponents = state.matchedComponents ?? [];
  const resolution = state.resolution;
  const customStubPaths = state.customStubPaths ?? {};
  const framework = state.framework ?? "react";

  // ── Build inventory ────────────────────────────────────────────────────────
  const inventory: ComponentInventoryRow[] = matchedComponents.map(
    (component, index) =>
      buildInventoryRow(component, index + 1, resolution, customStubPaths)
  );

  // ── Total estimate ─────────────────────────────────────────────────────────
  const activeComponents = resolution === "reduce_scope"
    ? matchedComponents.filter((c) => c.status !== "Missing")
    : matchedComponents;

  const allEstimates = activeComponents.map(estimateComponent);
  const estimateRange = sumEstimates(allEstimates);
  const totalEstimate: EstimateRange = {
    minHours: estimateRange.minHours,
    maxHours: estimateRange.maxHours,
    display: estimateRange.display,
  };

  // ── Build order ────────────────────────────────────────────────────────────
  const orderOfWork = buildOrderOfWork(matchedComponents, resolution);

  // ── Available context ──────────────────────────────────────────────────────
  const storyDetails = state.storybookStoryDetails ?? {};
  const availableComponentsContext = buildAvailableContext(matchedComponents, storyDetails);

  // ── Design tokens ──────────────────────────────────────────────────────────
  const designTokens = buildDesignTokenSummary(state.figmaTokensRaw);

  // ── Stub warnings ──────────────────────────────────────────────────────────
  const stubWarnings =
    resolution === "stubs"
      ? buildStubWarnings(matchedComponents, customStubPaths)
      : [];

  // ── Copy block ─────────────────────────────────────────────────────────────
  const copyBelowBlock = buildCopyBelowBlock(
    inventory,
    orderOfWork,
    availableComponentsContext,
    storyDetails,
    designTokens,
    framework,
    resolution,
    stubWarnings
  );

  const stateReason = resolution
    ? `Resolution "${resolution}" applied — ${activeComponents.length} component(s) in scope`
    : `All ${matchedComponents.length} component(s) available — ready to build`;

  const buildSpec: ScopedBuildSpec = {
    _schema: "storybook-figma-mcp/design-scope/v2",
    state: "OUTPUT_CONTEXT",
    stateReason,
    inventory,
    totalEstimate,
    orderOfWork,
    availableComponentsContext,
    designTokens,
    copyBelowBlock,
    stubWarnings,
    framework,
  };

  return {
    currentState: "OUTPUT_CONTEXT",
    stateReason,
    finalResult: buildSpec,
  };
}
