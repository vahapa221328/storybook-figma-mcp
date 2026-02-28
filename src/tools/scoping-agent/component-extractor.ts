/**
 * Figma design tree traversal and component extraction.
 *
 * The Figma MCP `get_design_context` tool can return the node data in several
 * different shapes depending on the version, the node type (page vs frame vs
 * component), and whether the file is a design file or a component library.
 *
 * This module handles all known shapes:
 *   Shape A — MCP content wrapper:   { content: [{ type:"text", text:"<JSON>" }] }
 *   Shape B — Direct node:           { id, name, type, children: [...] }
 *   Shape C — File-level document:   { document: { children: [...] } }
 *   Shape D — REST nodes map:        { nodes: { "1:2": { document: {...} } } }
 *   Shape E — Result wrapper:        { result: { node: {...} } }
 *   Shape F — Text description:      "Page contains Button, Card, DataTable..."
 *             → falls back to PascalCase extraction from the text
 *
 * IMPORTANT: logs the detected response shape to stderr at DEBUG level so
 * developers can diagnose "empty inventory" issues without guessing.
 */
import type { ComponentInfo } from "../scoping-types.js";

// ── Constants ──────────────────────────────────────────────────────────────────

/** Log tag for diagnostic stderr messages */
const LOG_TAG = "[scoping-agent:extractor]";

/**
 * Figma node types that represent a reusable UI component.
 *
 * FRAME and SECTION are intentionally excluded — they are layout containers
 * (e.g. "Header", "Content Area", "Section: Forms") and pollute the component
 * list with non-component noise. Only true component node types are collected:
 *
 *   COMPONENT     — a component definition in a library file
 *   COMPONENT_SET — a variant set (e.g. Button with Primary/Secondary variants)
 *   INSTANCE      — a placed component instance on a design screen (most common)
 */
const COMPONENT_NODE_TYPES = new Set([
  "COMPONENT",
  "COMPONENT_SET",
  "INSTANCE",
]);

/** Minimum character count for a normalised name to be considered real */
const MIN_COMPONENT_NAME_LENGTH = 2;

/**
 * Regex that matches auto-generated Figma names like "Frame 12", "Group 5",
 * "Rectangle 3", "Ellipse 1", "Vector 2".  These are not real component names.
 */
const AUTO_GENERATED_NAME = /^(frame|group|rectangle|ellipse|vector|polygon|star|line|arrow|image)\s*\d*$/i;

// ── Name normalisation ─────────────────────────────────────────────────────────

/**
 * Normalise a raw Figma node name to PascalCase for Storybook matching.
 *
 * Rules:
 *   - Split on whitespace, "/", "-", "_"
 *   - Capitalise the first letter of each word, preserve the rest
 *   - Collapse everything into a single CamelCase string
 *
 * Examples:
 *   "button / primary"  → "ButtonPrimary"
 *   "data-table"        → "DataTable"
 *   "StatsCard"         → "StatsCard"   (single word, no separators → preserved)
 *   "BUTTON"            → "BUTTON"      (all-caps preserved for matching symmetry)
 *
 * @param rawName - The raw name string from the Figma node or Storybook entry
 * @returns PascalCase-normalised name
 */
export function normalizeComponentName(rawName: string): string {
  const withSeparatorsNormalised = rawName
    .replace(/\s*[/\-]\s*/g, " ") // "Button / Primary" → "Button Primary"
    .trim();

  const parts = withSeparatorsNormalised.split(/[\s_]+/).filter(Boolean);

  // Single-word input (no separators): capitalise first letter, keep the rest
  // as-is so "StatsCard" stays "StatsCard" rather than becoming "Statscard".
  if (parts.length === 1) {
    const word = parts[0];
    return word.charAt(0).toUpperCase() + word.slice(1);
  }

  // Multi-word: capitalise each word's first letter, lowercase the rest so
  // "BUTTON PRIMARY" → "ButtonPrimary" (conventional PascalCase).
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("");
}

// ── Response shape detection ───────────────────────────────────────────────────

/**
 * Describe the top-level shape of an unknown value in one word.
 * Used for diagnostic logging so developers know what the Figma MCP returned.
 *
 * @param value - Any value returned by callFigmaTool
 * @returns A short descriptor like "mcp-content", "node-object", "string", "null"
 */
function describeShape(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return `string(${(value as string).slice(0, 60).replace(/\n/g, " ")}...)`;
  if (Array.isArray(value)) return `array[${(value as unknown[]).length}]`;
  if (typeof value !== "object") return typeof value;

  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.content)) return "mcp-content-wrapper";
  if (obj.document) return "file-document-wrapper";
  if (obj.nodes) return "rest-nodes-map";
  if (obj.result) return "result-wrapper";
  if (obj.id && obj.type) return `node(${obj.type}:${obj.name ?? obj.id})`;
  return `object(keys:${Object.keys(obj).slice(0, 5).join(",")})`;
}

// ── MCP response unwrapping ────────────────────────────────────────────────────

/**
 * Extract the innermost JSON design tree from a raw Figma MCP tool response.
 *
 * Peels away all known wrapper layers (MCP content, result, document) and
 * returns the innermost value.  Logs the detected shape to stderr.
 *
 * @param figmaResponse - Raw value returned by `callFigmaTool`
 * @returns The unwrapped JSON value ready for `walkTree`
 */
export function unwrapFigmaResponse(figmaResponse: unknown): unknown {
  process.stderr.write(`${LOG_TAG} Raw response shape: ${describeShape(figmaResponse)}\n`);

  // ── Shape A: MCP content wrapper ──────────────────────────────────────────
  const response = figmaResponse as { content?: Array<{ type?: string; text?: string }> };
  const textPart = response?.content?.find(
    (item) => item?.type === "text" && typeof item?.text === "string"
  );

  if (textPart?.text) {
    try {
      const parsed = JSON.parse(textPart.text);
      process.stderr.write(`${LOG_TAG} Unwrapped MCP content → ${describeShape(parsed)}\n`);
      return peelWrappers(parsed);
    } catch {
      // Text content is a natural-language description, not JSON.
      // Return it as a string; walkTree will hand it to the text fallback.
      process.stderr.write(`${LOG_TAG} MCP content is not JSON — using text fallback\n`);
      return textPart.text;
    }
  }

  // ── Already a plain object or string ──────────────────────────────────────
  return peelWrappers(figmaResponse);
}

/**
 * Peel off common result-wrapper layers from a parsed JSON value.
 *
 * Handles:
 *   { result: { node: {...} } }   → returns the inner node
 *   { result: {...} }             → returns result
 *   (anything else)               → returned as-is
 *
 * @param value - A parsed JSON value that may have wrapper layers
 * @returns The innermost meaningful value
 */
function peelWrappers(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;

  const obj = value as Record<string, unknown>;

  // Figma REST /v1/files result wrapper
  if (obj.result && typeof obj.result === "object") {
    const inner = obj.result as Record<string, unknown>;
    if (inner.node) return inner.node;
    return inner;
  }

  return value;
}

// ── Tree traversal ─────────────────────────────────────────────────────────────

/**
 * Recursively walk a Figma design tree node and collect component-like nodes.
 *
 * Handles all known child container shapes:
 *   - `children`: standard Figma node children array
 *   - `document`: { document: { children: [...] } } — file-level wrapper
 *   - `nodes`: { nodes: { "id": {...} } } — REST /v1/files/nodes map
 *   - top-level array: [ node, node, ... ]
 *
 * @param node      - Current node (any shape)
 * @param collected - Accumulator map (normalised name → ComponentInfo)
 */
function walkTree(node: unknown, collected: Map<string, ComponentInfo>): void {
  if (node === null || node === undefined) return;

  // Recurse into plain arrays
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, collected);
    return;
  }

  // Non-objects (strings, numbers) cannot contain nodes
  if (typeof node !== "object") return;

  const obj = node as Record<string, unknown>;
  const nodeName = typeof obj.name === "string" ? obj.name.trim() : "";
  const nodeType = typeof obj.type === "string" ? obj.type : "";

  // ── Collect this node if it looks like a component ─────────────────────────
  if (nodeName && COMPONENT_NODE_TYPES.has(nodeType)) {

    // ── Resolve the true component name ──────────────────────────────────────
    //
    // For INSTANCE nodes, the node's `name` is the designer's display label
    // (e.g. "Hero CTA", "Submit Button", "Nav Logo"). This is USELESS for
    // matching against Storybook. The real library component name lives in
    // `mainComponent.name` (e.g. "Button", "Input").
    //
    // Resolution order (INSTANCE only):
    //   1. mainComponent.name  — exact library reference ← most reliable
    //   2. Node name with "/" stripped  — fallback when MCP omits mainComponent
    //
    // For COMPONENT and COMPONENT_SET nodes (library files):
    //   Name is canonical — use as-is.
    let effectiveRawName = nodeName;

    if (nodeType === "INSTANCE") {
      const mainComp = obj.mainComponent as Record<string, unknown> | undefined;
      const mainName = typeof mainComp?.name === "string" ? mainComp.name.trim() : "";
      if (mainName) {
        effectiveRawName = mainName;
        process.stderr.write(
          `${LOG_TAG}   INSTANCE "${nodeName}" → library component "${mainName}"\n`
        );
      }
    }

    // Base name: first segment before "/" (Figma variant notation "Button / Primary" → "Button")
    const baseRawName = effectiveRawName.includes("/")
      ? effectiveRawName.split("/")[0].trim()
      : effectiveRawName.trim();

    const normalizedName = normalizeComponentName(baseRawName);
    const isLongEnough = normalizedName.length >= MIN_COMPONENT_NAME_LENGTH;
    const isNotAutoGenerated = !AUTO_GENERATED_NAME.test(baseRawName);
    const isNotPureNumber = !/^\d+$/.test(normalizedName);

    if (!isLongEnough || isNotAutoGenerated === false || isNotPureNumber === false) {
      // Skip noise
    } else {
      // ── Extract which variant properties this instance uses ─────────────────
      const variantsUsedNow: string[] = [];
      if (nodeType === "INSTANCE") {
        const compProps = obj.componentProperties as Record<string, unknown> | undefined;
        if (compProps) {
          for (const [propName, propVal] of Object.entries(compProps)) {
            const pv = propVal as Record<string, unknown>;
            if (pv?.type === "VARIANT" && typeof pv.value === "string") {
              variantsUsedNow.push(`${propName}=${pv.value}`);
            }
          }
        }
      }

      // ── Extract variant definitions from COMPONENT_SET ──────────────────────
      let variantDefinitions: Record<string, string[]> | undefined;
      if (nodeType === "COMPONENT_SET") {
        const propDefs = obj.componentPropertyDefinitions as
          | Record<string, Record<string, unknown>>
          | undefined;
        if (propDefs) {
          variantDefinitions = {};
          for (const [propName, propDef] of Object.entries(propDefs)) {
            const opts = propDef?.variantOptions;
            if (Array.isArray(opts)) {
              variantDefinitions[propName] = opts.map(String);
            }
          }
        }
      }

      const description =
        typeof obj.description === "string" && obj.description.trim()
          ? obj.description.trim()
          : undefined;

      if (collected.has(normalizedName)) {
        // Already seen: merge instance count and variant usage
        const existing = collected.get(normalizedName)!;
        collected.set(normalizedName, {
          ...existing,
          instanceCount: (existing.instanceCount ?? 1) + 1,
          variantsUsed: [...(existing.variantsUsed ?? []), ...variantsUsedNow],
        });
      } else {
        collected.set(normalizedName, {
          name: normalizedName,
          rawName: effectiveRawName,
          figmaType: nodeType,
          variantsUsed: variantsUsedNow,
          instanceCount: 1,
          variantDefinitions,
          description,
        });
      }
    }
  }

  // ── Recurse into children ──────────────────────────────────────────────────

  // Standard children array or document wrapper
  const childrenValue = obj.children ?? obj.document;
  if (Array.isArray(childrenValue)) {
    for (const child of childrenValue) walkTree(child, collected);
  } else if (childrenValue && typeof childrenValue === "object") {
    walkTree(childrenValue, collected);
  }

  // REST nodes map: { nodes: { "1:2": { document: {...} } } }
  const nodesMap = obj.nodes;
  if (nodesMap && typeof nodesMap === "object" && !Array.isArray(nodesMap)) {
    for (const child of Object.values(nodesMap as Record<string, unknown>)) {
      walkTree(child, collected);
    }
  }
}

// ── Text fallback ─────────────────────────────────────────────────────────────

/**
 * Extract component-like names from a plain-text Figma MCP response.
 *
 * When `get_design_context` returns a natural-language summary instead of JSON
 * (e.g. "The design contains Button, Modal, DataTable components"), this
 * function extracts PascalCase-looking tokens as candidate component names.
 *
 * This is a best-effort fallback — it will miss components with lowercase names
 * and may include false positives from regular English words.
 *
 * @param text - Plain-text response from the Figma MCP
 * @returns Array of candidate component names
 */
function extractNamesFromText(text: string): ComponentInfo[] {
  // Match words that start with an uppercase letter followed by at least
  // one more letter (catches "Button", "DataTable", "NavBar" but not "I", "A")
  const pascalCasePattern = /\b([A-Z][a-zA-Z]{2,})\b/g;

  // Common English words to exclude (they're not component names)
  const STOP_WORDS = new Set([
    "The", "This", "That", "These", "Those", "Here", "There",
    "When", "Where", "What", "Which", "With", "From", "Into",
    "Page", "Frame", "Node", "File", "Design", "Figma", "Layer",
    "Component", "Instance", "Group", "Section", "Canvas",
    "Please", "Note", "Also", "However",
  ]);

  const found = new Set<string>();
  const results: ComponentInfo[] = [];

  let match: RegExpExecArray | null;
  while ((match = pascalCasePattern.exec(text)) !== null) {
    const word = match[1];
    if (!STOP_WORDS.has(word) && !found.has(word)) {
      found.add(word);
      results.push({ name: word, rawName: word, figmaType: "UNKNOWN" });
    }
  }

  return results;
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Extract all component-like nodes from a Figma `get_design_context` response.
 *
 * Handles every known response shape.  When the response is a text description,
 * falls back to PascalCase extraction.  Logs diagnostics to stderr.
 *
 * @param figmaDesignResponse - Raw value returned by `callFigmaTool("get_design_context", ...)`
 * @returns Deduplicated `ComponentInfo` array, sorted by name
 */
export function extractComponentsFromTree(
  figmaDesignResponse: unknown
): ComponentInfo[] {
  const designTree = unwrapFigmaResponse(figmaDesignResponse);

  // ── Text fallback when the response isn't JSON ─────────────────────────────
  if (typeof designTree === "string") {
    process.stderr.write(`${LOG_TAG} Response is plain text — using PascalCase fallback\n`);
    const fromText = extractNamesFromText(designTree);
    process.stderr.write(`${LOG_TAG} Text fallback found ${fromText.length} candidate names\n`);
    return fromText;
  }

  // ── Standard JSON tree walk ────────────────────────────────────────────────
  const collected = new Map<string, ComponentInfo>();
  walkTree(designTree, collected);

  const results = Array.from(collected.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  process.stderr.write(
    `${LOG_TAG} Tree walk found ${results.length} component(s): ` +
    `${results.slice(0, 8).map(c => c.rawName).join(", ")}` +
    (results.length > 8 ? ` +${results.length - 8} more` : "") +
    "\n"
  );

  return results;
}
