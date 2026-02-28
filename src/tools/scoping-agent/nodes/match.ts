/**
 * MATCH node — second node in the scoping pipeline.
 *
 * Responsibilities:
 *   1. Fetch the Storybook component inventory
 *   2. Optionally fetch the Figma Code Connect map for smarter matching
 *   3. Normalise all Storybook component names to PascalCase
 *   4. Classify each required component as Available / Partial / Missing
 *   5. Retry once if Storybook is unreachable
 *   6. Set currentState = STUCK if both attempts fail
 *
 * Matching rules (in priority order):
 *   1. Code Connect map match → Available (with codeConnectRef)
 *   2. Exact PascalCase match in Storybook → Available
 *   3. Storybook name starts with component name (prefix) → Partial
 *   4. Component name starts with a Storybook name (sub-component) → Partial
 *   5. No match → Missing
 */
import { callStorybookTool, getStorybookClient } from "../../../storybook/client.js";
import { callFigmaTool } from "../../../figma/client.js";
import { normalizeComponentName } from "../component-extractor.js";
import type { MatchedComponent, ComponentStatus, StorybookMode } from "../../scoping-types.js";
import type { ScopingStateType } from "../state.js";
import type { Config } from "../../../config.js";

/** Log tag for all stderr messages from this module */
const LOG_TAG = "[scoping-agent:match]";

// ── Types ──────────────────────────────────────────────────────────────────────

/**
 * Rich metadata for a single Storybook component, extracted from
 * `get_all_stories_metadata`. Used to populate real prop docs in the output.
 */
export interface StorybookEntryDetail {
  /** Storybook title path, e.g. "Components/Button" */
  rawTitle: string;
  /** Prop names from argTypes (real documented props, not guesses) */
  keyProps: string[];
  /** Allowed values per prop, from argTypes[].options */
  propOptions: Record<string, string[]>;
  /** Named story exports, e.g. ["Primary", "Secondary", "Ghost"] */
  variants: string[];
}

// ── Storybook inventory fetch ──────────────────────────────────────────────────

/**
 * Extract a normalized PascalCase component name from a single Storybook story item.
 *
 * Resolution order:
 *   1. `componentName` field — explicit name, always trust this
 *   2. Last segment of `title` path — "Components/Button" → "Button"
 */
function extractStoryComponentName(item: Record<string, unknown>): string | null {
  const componentName = item.componentName;
  if (typeof componentName === "string" && componentName.trim().length >= 2) {
    return normalizeComponentName(componentName.trim());
  }

  const title = item.title;
  if (typeof title === "string" && title.trim()) {
    const segments = title.split("/").map((s) => s.trim()).filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    if (lastSegment && lastSegment.length >= 2) {
      return normalizeComponentName(lastSegment);
    }
  }

  return null;
}

/**
 * Extract the text body from an MCP content wrapper.
 *
 * Handles:
 *   A) { content: [{ type: "text", text: "..." }] }
 *   B) Plain string
 */
function extractTextFromMcpResult(toolResult: unknown): string | null {
  const response = toolResult as Record<string, unknown>;
  if (Array.isArray(response?.content)) {
    const textPart = (response.content as Array<{ type?: string; text?: string }>)
      .find((item) => item?.type === "text" && typeof item?.text === "string");
    return textPart?.text ?? null;
  }
  if (typeof toolResult === "string") return toolResult;
  return null;
}

/**
 * Parse the markdown list format returned by `list-all-documentation`.
 *
 * Format:
 *   # Components
 *   - Button (components-button)
 *   - IconButton (components-icon-button)
 *   ...
 *
 * Extracts:
 *   - name: "Button" (PascalCase, used for matching)
 *   - rawTitle: "Components/Button" (Storybook path, from story-id)
 */
function parseMarkdownComponentList(text: string): {
  names: Set<string>;
  details: Record<string, StorybookEntryDetail>;
} {
  const names = new Set<string>();
  const details: Record<string, StorybookEntryDetail> = {};

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("- ")) continue;

    // "- Button (components-button)" or "- Button" (no story id)
    const match = trimmed.match(/^-\s+(.+?)\s*(?:\(([^)]+)\))?$/);
    if (!match) continue;

    const rawName = match[1].trim();
    const storyId = match[2]?.trim() ?? "";

    const normalized = normalizeComponentName(rawName);
    if (!normalized || normalized.length < 2) continue;

    names.add(normalized);

    // Convert story-id "components-button" → "Components/Button"
    const rawTitle = storyId
      ? storyId
          .split("-")
          .map((seg, i) => i === 0
            ? seg.charAt(0).toUpperCase() + seg.slice(1)
            : seg.charAt(0).toUpperCase() + seg.slice(1)
          )
          .join("/")
      : rawName;

    if (!details[normalized]) {
      details[normalized] = { rawTitle, keyProps: [], propOptions: {}, variants: [] };
    }
  }

  return { names, details };
}

/**
 * Unwrap an MCP content wrapper and return the parsed JSON array, or null.
 *
 * Handles two shapes:
 *   A) { content: [{ type: "text", text: "[...]" }] }
 *   B) Direct array: [{ ... }, ...]
 */
function unwrapStorybookResponse(toolResult: unknown): unknown[] | null {
  const text = extractTextFromMcpResult(toolResult);
  if (text) {
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (Array.isArray(toolResult)) return toolResult as unknown[];
  return null;
}

/**
 * Parse the rich Storybook inventory from a `get_all_stories_metadata` response.
 *
 * Extracts component names AND real prop documentation (argTypes, variant names).
 * This is what powers accurate "Available component" context in the output.
 *
 * @param toolResult - Raw MCP tool response
 * @returns Component names + rich metadata keyed by normalized component name
 */
function parseStorybookRichInventory(toolResult: unknown): {
  names: Set<string>;
  details: Record<string, StorybookEntryDetail>;
} {
  const names = new Set<string>();
  const details: Record<string, StorybookEntryDetail> = {};

  try {
    const itemsArray = unwrapStorybookResponse(toolResult);
    if (!itemsArray) {
      process.stderr.write(`${LOG_TAG} Could not unwrap Storybook rich response\n`);
      return { names, details };
    }

    for (const item of itemsArray) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;

      const compName = extractStoryComponentName(entry);
      if (!compName) continue;
      names.add(compName);

      // Build rich metadata from argTypes (available in get_all_stories_metadata)
      const argTypes = Array.isArray(entry.argTypes) ? entry.argTypes : [];
      const rawVariants = Array.isArray(entry.variants) ? entry.variants : [];

      const keyProps: string[] = [];
      const propOptions: Record<string, string[]> = {};

      for (const at of argTypes) {
        const argType = at as Record<string, unknown>;
        const propName = typeof argType.name === "string" ? argType.name : null;
        if (!propName) continue;
        keyProps.push(propName);
        if (Array.isArray(argType.options) && argType.options.length > 0) {
          propOptions[propName] = (argType.options as unknown[])
            .map(String)
            .filter(Boolean);
        }
      }

      const variants: string[] = rawVariants
        .map((v: unknown) => {
          const variant = v as Record<string, unknown>;
          return typeof variant.name === "string" ? variant.name : null;
        })
        .filter(Boolean) as string[];

      // Only set if we have richer data than a previous entry (dedup by name)
      if (!details[compName] || keyProps.length > details[compName].keyProps.length) {
        details[compName] = {
          rawTitle: typeof entry.title === "string" ? entry.title : compName,
          keyProps,
          propOptions,
          variants,
        };
      }
    }

    const withProps = Object.values(details).filter((d) => d.keyProps.length > 0).length;
    process.stderr.write(
      `${LOG_TAG} Rich inventory: ${names.size} components ` +
      `(${withProps} with documented props, ` +
      `${Object.values(details).reduce((n, d) => n + d.variants.length, 0)} total variants)\n`
    );

    if (names.size === 0 && itemsArray.length > 0) {
      process.stderr.write(
        `${LOG_TAG} WARNING: 0 names from ${itemsArray.length} items. ` +
        `First: ${JSON.stringify(itemsArray[0]).slice(0, 300)}\n`
      );
    }
  } catch (error) {
    process.stderr.write(`${LOG_TAG} parseStorybookRichInventory error: ${error}\n`);
  }

  return { names, details };
}

/**
 * Fetch the Storybook component inventory with rich prop metadata.
 *
 * Strategy (both builtin and external):
 *   1. Try `get_all_stories_metadata` — returns argTypes, variants, defaultArgs
 *   2. Fall back to `get_stories` — returns name/title only (no prop docs)
 *
 * Previously the builtin path used `get_stories` (no docs). This was wrong.
 * Both paths now prefer `get_all_stories_metadata`.
 *
 * @param config - Server config with Storybook MCP URL
 * @returns names, rich details, storybookMode, retryCount
 */
/**
 * Candidate Storybook tool names to try, in priority order.
 * Different Storybook MCP versions expose different tool names.
 */
const STORYBOOK_LIST_TOOLS = [
  "list-all-documentation",    // @storybook/addon-mcp ≥ 0.3 (kebab-case, markdown response)
  "get_all_stories_metadata",  // older storybook-mcp (JSON array response)
  "get_stories",               // fallback (minimal, no prop docs)
  "preview-stories",           // some custom setups
];

async function fetchStorybookInventory(config: Config): Promise<{
  names: Set<string>;
  details: Record<string, StorybookEntryDetail>;
  storybookMode: StorybookMode;
  retryCount: number;
}> {
  const { usingBuiltin } = await getStorybookClient(config);
  const storybookMode: StorybookMode = usingBuiltin ? "builtin" : "external";
  let lastError: unknown;

  for (let i = 0; i < STORYBOOK_LIST_TOOLS.length; i++) {
    const toolName = STORYBOOK_LIST_TOOLS[i];
    try {
      const result = await callStorybookTool(toolName, {}, config);

      // Check for tool-not-found error in the response
      const asObj = result as Record<string, unknown>;
      if (asObj?.isError === true) {
        const errText = (asObj.content as Array<{ text?: string }>)?.[0]?.text ?? "";
        if (errText.includes("not found") || errText.includes("not supported")) {
          process.stderr.write(`${LOG_TAG} ${toolName} not found — trying next\n`);
          continue;
        }
      }

      // Try markdown format first (list-all-documentation style)
      const text = extractTextFromMcpResult(result);
      if (text && text.includes("\n- ")) {
        const { names, details } = parseMarkdownComponentList(text);
        if (names.size > 0) {
          process.stderr.write(`${LOG_TAG} Using ${toolName} (markdown mode, ${names.size} components)\n`);
          return { names, details, storybookMode, retryCount: i };
        }
      }

      // Try JSON array format (get_all_stories_metadata / get_stories style)
      const { names, details } = parseStorybookRichInventory(result);
      if (names.size > 0) {
        process.stderr.write(`${LOG_TAG} Using ${toolName} (JSON mode, ${names.size} components)\n`);
        return { names, details, storybookMode, retryCount: i };
      }

      process.stderr.write(`${LOG_TAG} ${toolName} returned 0 components — trying next\n`);
    } catch (err) {
      process.stderr.write(`${LOG_TAG} ${toolName} failed: ${err}\n`);
      lastError = err;
    }
  }

  throw new Error(`All Storybook inventory tools failed. Last error: ${lastError}`);
}

// ── Code Connect map fetch ─────────────────────────────────────────────────────

/**
 * Fetch the Figma Code Connect map to find components with existing code mappings.
 *
 * Returns an empty map if Code Connect is not set up — it's an optional enhancement.
 *
 * @param nodeId  - Figma node ID
 * @param fileKey - Figma file key (optional)
 * @param config  - Server config
 * @returns Map of normalized PascalCase name → code connect reference string
 */
async function fetchCodeConnectMap(
  nodeId: string,
  fileKey: string | undefined,
  config: Config
): Promise<Map<string, string>> {
  const codeConnectMap = new Map<string, string>();
  try {
    const params: Record<string, unknown> = { nodeId };
    if (fileKey) params.fileKey = fileKey;
    const result = await callFigmaTool("get_code_connect_map", params, config);

    // Code connect map response: { content: [{ type: "text", text: "[{name, component}]" }] }
    const response = result as { content?: Array<{ type?: string; text?: string }> };
    const textPart = response?.content?.find((item) => item?.type === "text");
    if (!textPart?.text) return codeConnectMap;

    const entries = JSON.parse(textPart.text) as unknown;
    if (!Array.isArray(entries)) return codeConnectMap;

    for (const entry of entries) {
      const item = entry as { name?: string; component?: string };
      if (item.name && item.component) {
        codeConnectMap.set(normalizeComponentName(item.name), item.component);
      }
    }
    process.stderr.write(`${LOG_TAG} Code Connect map: ${codeConnectMap.size} entries\n`);
  } catch {
    // Code Connect not configured — that's fine, skip it
  }
  return codeConnectMap;
}

// ── Matching logic ─────────────────────────────────────────────────────────────

/**
 * Classify a single Figma component against the Storybook inventory.
 *
 * Matching priority:
 *   1. Code Connect map entry (exact reference from Figma)
 *   2. Exact PascalCase match against Storybook name
 *   3. Case-insensitive exact match (handles "button" vs "Button")
 *   4. Storybook name is the canonical base of the Figma name
 *      e.g. Figma="NavigationItem", Storybook="Navigation" — word-boundary prefix
 *   5. Missing
 *
 * NOTE: Storybook component names are the source of truth here. The storyPath
 * in the result is always a Storybook name, not the raw Figma name.
 *
 * @param componentName  - Normalized PascalCase name from Figma (from mainComponent.name)
 * @param storybookNames - Set of all normalized Storybook component names
 * @param codeConnectMap - Figma Code Connect mappings (may be empty)
 * @param storyDetails   - Rich story metadata for storyPath lookup
 */
function classifyComponent(
  componentName: string,
  storybookNames: Set<string>,
  codeConnectMap: Map<string, string>,
  storyDetails: Record<string, { rawTitle: string }>
): { status: ComponentStatus; storyPath?: string; codeConnectRef?: string } {
  // 1. Code Connect (most authoritative — Figma explicitly mapped this component)
  const codeRef = codeConnectMap.get(componentName);
  if (codeRef) {
    return { status: "Available", codeConnectRef: codeRef };
  }

  // 2. Exact PascalCase match — canonical Storybook name
  if (storybookNames.has(componentName)) {
    return {
      status: "Available",
      storyPath: storyDetails[componentName]?.rawTitle ?? componentName,
    };
  }

  // 3. Case-insensitive exact match (handles "button" / "Button" normalization edge cases)
  const lowerFigma = componentName.toLowerCase();
  for (const sbName of storybookNames) {
    if (sbName.toLowerCase() === lowerFigma) {
      return {
        status: "Available",
        storyPath: storyDetails[sbName]?.rawTitle ?? sbName,
      };
    }
  }

  // 4. Partial match: the Storybook name is a meaningful prefix of the Figma name
  //    AND the remaining suffix starts at a PascalCase word boundary.
  //    e.g. Figma="IconButton", Storybook="Button" → suffix="Icon" ends at uppercase B → Partial
  //    BUT: Figma="ButtonGroup", Storybook="Button" → "ButtonGroup" has extra "Group" after "Button"
  //         which starts at uppercase G → only Partial if sbName is ≥ 4 chars to avoid noise.
  for (const sbName of storybookNames) {
    if (sbName.length < 4) continue; // too short to be a meaningful partial anchor
    // Figma name starts with the Storybook name and the next char is uppercase (word boundary)
    if (
      componentName.startsWith(sbName) &&
      componentName.length > sbName.length &&
      /^[A-Z]/.test(componentName.slice(sbName.length))
    ) {
      return {
        status: "Partial",
        storyPath: storyDetails[sbName]?.rawTitle ?? sbName,
      };
    }
    // Storybook name starts with the Figma name (Figma name is a base)
    if (
      sbName.startsWith(componentName) &&
      sbName.length > componentName.length &&
      componentName.length >= 4 &&
      /^[A-Z]/.test(sbName.slice(componentName.length))
    ) {
      return {
        status: "Partial",
        storyPath: storyDetails[sbName]?.rawTitle ?? sbName,
      };
    }
  }

  return { status: "Missing" };
}

// ── MATCH node ─────────────────────────────────────────────────────────────────

/**
 * Execute the MATCH phase of the scoping pipeline.
 *
 * Fetches the Storybook inventory and classifies each required component.
 * On unrecoverable Storybook error, sets `currentState = "STUCK"`.
 *
 * @param state  - Current scoping agent state
 * @param config - Server config
 * @returns Partial state update with matchedComponents, storybookInventory, etc.
 */
export async function matchNode(
  state: ScopingStateType,
  config: Config
): Promise<Partial<ScopingStateType>> {
  process.stderr.write(`${LOG_TAG} Starting MATCH\n`);

  const requiredComponents = state.requiredComponents ?? [];

  // ── Fetch Storybook inventory ──────────────────────────────────────────────
  let storybookNames: Set<string>;
  let storybookDetails: Record<string, StorybookEntryDetail>;
  let storybookMode: StorybookMode;
  let matchRetries = state.matchRetries ?? 0;

  try {
    const inventory = await fetchStorybookInventory(config);
    storybookNames = inventory.names;
    storybookDetails = inventory.details;
    storybookMode = inventory.storybookMode;
    matchRetries += inventory.retryCount;

    if (storybookNames.size === 0) {
      process.stderr.write(
        `${LOG_TAG} WARNING: Storybook inventory returned 0 components. ` +
        `Mode: ${storybookMode}. ` +
        `All ${requiredComponents.length} Figma components will be classified as Missing.\n`
      );
    } else {
      process.stderr.write(
        `${LOG_TAG} Storybook inventory: ${storybookNames.size} components (mode: ${storybookMode})\n` +
        `${LOG_TAG} Sample: ${Array.from(storybookNames).slice(0, 5).join(", ")}\n`
      );
    }
  } catch (error) {
    process.stderr.write(`${LOG_TAG} Storybook fetch failed: ${error}\n`);
    return {
      currentState: "STUCK",
      stateReason: `Storybook inventory fetch failed: ${error}`,
      matchRetries: matchRetries + 1,
    };
  }

  // ── Fetch Code Connect map (optional) ─────────────────────────────────────
  const codeConnectMap = state.figmaNodeId
    ? await fetchCodeConnectMap(state.figmaNodeId, state.figmaFileKey, config)
    : new Map<string, string>();

  // ── Classify each required component ──────────────────────────────────────
  // classifyComponent uses Storybook names as canonical — the storyPath in the
  // result is always the Storybook title, not the Figma instance name.
  const matchedComponents: MatchedComponent[] = requiredComponents.map((component) => {
    const classification = classifyComponent(
      component.name,
      storybookNames,
      codeConnectMap,
      storybookDetails
    );
    return { ...component, ...classification };
  });

  const availableCount = matchedComponents.filter((c) => c.status === "Available").length;
  const partialCount = matchedComponents.filter((c) => c.status === "Partial").length;
  const missingCount = matchedComponents.filter((c) => c.status === "Missing").length;

  process.stderr.write(
    `${LOG_TAG} Match results: ${availableCount} available, ${partialCount} partial, ${missingCount} missing\n`
  );

  return {
    currentState: "VERIFY",
    stateReason: `Matched ${requiredComponents.length} components against ${storybookNames.size} Storybook stories`,
    storybookInventory: Array.from(storybookNames).sort(),
    storybookMode,
    storybookStoryDetails: storybookDetails,
    matchedComponents,
    matchRetries,
  };
}
