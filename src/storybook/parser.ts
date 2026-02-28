/**
 * Storybook CSF3 story file parser.
 *
 * Extracts component metadata from `.stories.ts/tsx/js/jsx` files using
 * regex-based parsing (no TypeScript AST dependency).  This is intentionally
 * lightweight — it covers the common CSF3 patterns but won't parse every edge case.
 *
 * Parsed data:
 *   - Component title and name from the default export / meta object
 *   - argTypes (prop names, types, options, descriptions)
 *   - defaultArgs from the meta `args` field
 *   - Named story variants with their own args
 */
import fs from "fs/promises";

// ── Output types ─────────────────────────────────────────────────────────────────

/** A single arg type entry from a Storybook argTypes definition */
export interface ArgType {
  /** Prop name */
  name: string;
  /** TypeScript type name (e.g. "string", "boolean") */
  type?: string;
  /** Human-readable description */
  description?: string;
  /** Default value if specified */
  defaultValue?: unknown;
  /** Allowed string values (from `options: [...]`) */
  options?: string[];
  /** Control type (e.g. "select", "boolean") */
  control?: string;
}

/** A named story variant with its own args */
export interface StoryVariant {
  /** Export name of the story (e.g. "Primary", "Disabled") */
  name: string;
  /** Args specific to this story variant */
  args: Record<string, unknown>;
}

/** Full metadata extracted from a single story file */
export interface StoryMetadata {
  /** Storybook title (e.g. "Components/Button") */
  title: string;
  /** Component name (e.g. "Button") */
  componentName: string;
  /** Absolute path to the story file */
  filePath: string;
  /** Prop type definitions */
  argTypes: ArgType[];
  /** Default args from the meta object */
  defaultArgs: Record<string, unknown>;
  /** Named story variants */
  variants: StoryVariant[];
}

// ── Balanced block extraction ─────────────────────────────────────────────────────

/**
 * Extract the content between `{ }` following a given keyword in source code.
 *
 * Uses bracket counting to correctly handle nested objects.
 * Example: `extractBalancedBlock(src, "argTypes")` extracts the object body
 * following `argTypes: {`.
 *
 * @param sourceCode - Full source file content
 * @param keyword    - Object key to search for (e.g. "argTypes")
 * @returns Content between the outermost `{ }`, or empty string if not found
 */
function extractBalancedBlock(sourceCode: string, keyword: string): string {
  const keywordPattern = new RegExp(`${keyword}\\s*:\\s*\\{`);
  const startIndex = sourceCode.search(keywordPattern);
  if (startIndex === -1) return "";

  const openBraceIndex = sourceCode.indexOf("{", startIndex);
  if (openBraceIndex === -1) return "";

  let depth = 0;
  for (let i = openBraceIndex; i < sourceCode.length; i++) {
    if (sourceCode[i] === "{") depth++;
    else if (sourceCode[i] === "}") {
      depth--;
      if (depth === 0) return sourceCode.slice(openBraceIndex + 1, i);
    }
  }
  return "";
}

// ── Field extractors ──────────────────────────────────────────────────────────────

/**
 * Extract a single quoted/backtick/double-quoted string field value from a code block.
 *
 * @param block     - Source block to search in
 * @param fieldName - The object key to look up (e.g. "title")
 * @returns The string value, or empty string if not found
 */
function extractStringField(block: string, fieldName: string): string {
  const pattern = new RegExp(`${fieldName}\\s*:\\s*['"\`]([^'"\`]+)['"\`]`);
  const match = block.match(pattern);
  return match ? match[1] : "";
}

/**
 * Extract the meta object block from a CSF3 story file.
 *
 * Handles both:
 *   `export default { ... }` (inline)
 *   `const meta = { ... }` (variable form)
 *
 * @param sourceCode - Full story file source
 * @returns The meta object source block, or empty string if not found
 */
function extractMetaBlock(sourceCode: string): string {
  const inlineDefault = sourceCode.match(
    /export\s+default\s+(?:satisfies\s+Meta[^{]*)?(\{[\s\S]*?\})\s*(?:satisfies\s+Meta[^;]*)?;/
  );
  if (inlineDefault) return inlineDefault[1];

  const metaConst = sourceCode.match(
    /const\s+meta(?:\s*:\s*Meta[^=]*)?\s*=\s*(\{[\s\S]*?\})\s*(?:satisfies\s+Meta[^;]*)?;/
  );
  return metaConst ? metaConst[1] : "";
}

// ── ArgType parser ────────────────────────────────────────────────────────────────

/**
 * Parse all `argTypes` entries from the story file source.
 *
 * @param sourceCode - Full story file source
 * @returns Array of parsed `ArgType` objects
 */
function extractArgTypes(sourceCode: string): ArgType[] {
  const argTypes: ArgType[] = [];
  const argTypesBlock = extractBalancedBlock(sourceCode, "argTypes");
  if (!argTypesBlock) return argTypes;

  const entryPattern = /(\w+)\s*:\s*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/g;
  let entryMatch: RegExpExecArray | null;

  while ((entryMatch = entryPattern.exec(argTypesBlock)) !== null) {
    const propName = entryMatch[1];
    const propBody = entryMatch[2];
    const argType: ArgType = { name: propName };

    const descriptionMatch = propBody.match(/description\s*:\s*['"`]([^'"`]*)['"`]/);
    if (descriptionMatch) argType.description = descriptionMatch[1];

    const controlMatch = propBody.match(/control\s*:\s*['"`]([^'"`]*)['"`]/);
    if (controlMatch) argType.control = controlMatch[1];

    const optionsMatch = propBody.match(/options\s*:\s*\[([^\]]*)\]/);
    if (optionsMatch) {
      argType.options = optionsMatch[1]
        .split(",")
        .map((option) => option.trim().replace(/['"]/g, ""))
        .filter(Boolean);
    }

    const typeMatch =
      propBody.match(/type\s*:\s*\{[^}]*name\s*:\s*['"`]([^'"`]*)['"`]/) ??
      propBody.match(/type\s*:\s*['"`]([^'"`]*)['"`]/);
    if (typeMatch) argType.type = typeMatch[1];

    argTypes.push(argType);
  }

  return argTypes;
}

// ── Args parser ───────────────────────────────────────────────────────────────────

/**
 * Parse a flat key-value `args` block into a typed object.
 *
 * Converts literal values: "true"/"false" → boolean, numeric strings → number.
 *
 * @param argsBlock - The content between `args: { ... }`
 * @returns Parsed args as a plain object
 */
function parseArgsBlock(argsBlock: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const kvPattern = /(\w+)\s*:\s*(['"`]?)([^,}\n]+)\2/g;
  let kvMatch: RegExpExecArray | null;

  while ((kvMatch = kvPattern.exec(argsBlock)) !== null) {
    const rawValue = kvMatch[3].trim();
    if (rawValue === "true") {
      args[kvMatch[1]] = true;
    } else if (rawValue === "false") {
      args[kvMatch[1]] = false;
    } else if (!isNaN(Number(rawValue))) {
      args[kvMatch[1]] = Number(rawValue);
    } else {
      args[kvMatch[1]] = rawValue.replace(/['"]/g, "");
    }
  }

  return args;
}

/**
 * Extract the default `args` from the meta object.
 *
 * @param sourceCode - Full story file source
 * @returns Parsed default args object
 */
function extractDefaultArgs(sourceCode: string): Record<string, unknown> {
  const metaBlock = extractMetaBlock(sourceCode);
  const argsBlock = extractBalancedBlock(metaBlock, "args");
  return argsBlock ? parseArgsBlock(argsBlock) : {};
}

// ── Story variant extractor ───────────────────────────────────────────────────────

/**
 * Extract all named story exports as variants.
 *
 * Matches `export const StoryName = { ... }` or `export const StoryName: Story = { ... }`.
 *
 * @param sourceCode - Full story file source
 * @returns Array of story variants with their args
 */
function extractVariants(sourceCode: string): StoryVariant[] {
  const variants: StoryVariant[] = [];
  const storyPattern = /export\s+const\s+(\w+)\s*(?::\s*Story[^=]*)?\s*=\s*\{([\s\S]*?)\};/g;
  let storyMatch: RegExpExecArray | null;

  while ((storyMatch = storyPattern.exec(sourceCode)) !== null) {
    const exportName = storyMatch[1];
    if (exportName === "default") continue;

    const argsBlock = extractBalancedBlock(storyMatch[2], "args");
    const args = argsBlock ? parseArgsBlock(argsBlock) : {};
    variants.push({ name: exportName, args });
  }

  return variants;
}

// ── Public API ────────────────────────────────────────────────────────────────────

/**
 * Parse a Storybook CSF3 story file and return its metadata.
 *
 * @param filePath - Absolute path to the story file
 * @returns Parsed `StoryMetadata` for the file
 * @throws If the file cannot be read
 */
export async function parseStoryFile(filePath: string): Promise<StoryMetadata> {
  const sourceCode = await fs.readFile(filePath, "utf-8");

  const metaBlock = extractMetaBlock(sourceCode);
  const title = extractStringField(metaBlock, "title");
  const componentName =
    sourceCode.match(/component\s*:\s*['"`]?(\w+)['"`]?/)?.[1] ??
    title.split("/").pop() ??
    "";

  return {
    title,
    componentName,
    filePath,
    argTypes: extractArgTypes(sourceCode),
    defaultArgs: extractDefaultArgs(sourceCode),
    variants: extractVariants(sourceCode),
  };
}
