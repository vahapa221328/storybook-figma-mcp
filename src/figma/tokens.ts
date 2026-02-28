/**
 * Figma design token parser.
 *
 * Parses the raw response from the Figma `get_variable_defs` MCP tool into
 * structured color, spacing, and typography token arrays.
 *
 * Token types recognised:
 *   COLOR  → `ColorToken` with CSS rgb/rgba value
 *   FLOAT  → `SpacingToken` with pixel value
 *   STRING → `TypographyToken` if the name contains "font"
 */

// ── Token type definitions ──────────────────────────────────────────────────────

/** A color variable from Figma, formatted as a CSS rgb/rgba string */
export interface ColorToken {
  /** Variable name (e.g. "colors/primary/500") */
  name: string;
  /** CSS color value (e.g. "rgb(37, 99, 235)") */
  value: string;
  /** Optional resolved value when the variable references another variable */
  resolvedValue?: string;
  /** Optional description from the Figma variable */
  description?: string;
}

/** A spacing/numeric variable from Figma */
export interface SpacingToken {
  /** Variable name (e.g. "spacing/4") */
  name: string;
  /** Numeric or string value */
  value: number | string;
  /** Unit string, typically "px" */
  unit?: string;
}

/** A typography-related string variable from Figma */
export interface TypographyToken {
  /** Variable name (e.g. "typography/fontFamily/sans") */
  name: string;
  /** CSS font-family value */
  fontFamily?: string;
  /** Font size (number in px or string with unit) */
  fontSize?: number | string;
  /** Font weight (number or string) */
  fontWeight?: number | string;
  /** Line height (number or string) */
  lineHeight?: number | string;
  /** Letter spacing (number or string) */
  letterSpacing?: number | string;
}

/** Aggregated design tokens parsed from a Figma `get_variable_defs` response */
export interface FigmaTokens {
  colors: ColorToken[];
  spacing: SpacingToken[];
  typography: TypographyToken[];
  /** The original raw response (for debugging) */
  raw: unknown;
}

// ── Color formatting ────────────────────────────────────────────────────────────

/**
 * Format a Figma color value object `{ r, g, b, a? }` as a CSS rgb/rgba string.
 *
 * Figma stores color channels as 0–1 floats; this converts them to 0–255 integers.
 *
 * @param value - The raw color value from the Figma variable
 * @returns CSS color string, or JSON representation for unrecognised shapes
 */
function formatColorValue(value: unknown): string {
  if (!value || typeof value !== "object") return String(value ?? "");

  const colorChannels = value as Record<string, number>;
  const hasRgb = "r" in colorChannels && "g" in colorChannels && "b" in colorChannels;

  if (!hasRgb) return JSON.stringify(value);

  const red = Math.round((colorChannels.r ?? 0) * 255);
  const green = Math.round((colorChannels.g ?? 0) * 255);
  const blue = Math.round((colorChannels.b ?? 0) * 255);
  const alpha = colorChannels.a ?? 1;

  return alpha < 1
    ? `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(2)})`
    : `rgb(${red}, ${green}, ${blue})`;
}

// ── Token extraction ────────────────────────────────────────────────────────────

/**
 * Extract tokens from a single Figma variable entry.
 *
 * Mutates the `tokens` object by appending to the appropriate array.
 *
 * @param variable - One entry from the `variables` array in the API response
 * @param tokens   - The accumulator to push the parsed token into
 */
function extractVariableToken(
  variable: Record<string, unknown>,
  tokens: FigmaTokens
): void {
  const variableName = String(variable.name ?? "");
  const resolvedType = String(variable.resolvedType ?? "");
  const valuesByMode = variable.valuesByMode as Record<string, unknown> | undefined;
  const firstModeValue = valuesByMode
    ? Object.values(valuesByMode)[0]
    : undefined;

  if (resolvedType === "COLOR") {
    tokens.colors.push({
      name: variableName,
      value: formatColorValue(firstModeValue),
      description: variable.description as string | undefined,
    });
  } else if (resolvedType === "FLOAT") {
    tokens.spacing.push({
      name: variableName,
      value: firstModeValue as number,
      unit: "px",
    });
  } else if (resolvedType === "STRING") {
    const isFontRelated = variableName.toLowerCase().includes("font");
    if (isFontRelated) {
      tokens.typography.push({
        name: variableName,
        fontFamily: String(firstModeValue ?? ""),
      });
    }
  }
}

// ── Public API ──────────────────────────────────────────────────────────────────

/**
 * Parse a raw Figma `get_variable_defs` response into structured design tokens.
 *
 * Returns empty arrays for any token type that cannot be parsed.
 * The original `rawTokenData` is always preserved as `tokens.raw`.
 *
 * @param rawTokenData - Raw value returned by `callFigmaTool("get_variable_defs", ...)`
 * @returns Structured `FigmaTokens` object
 */
export function parseTokens(rawTokenData: unknown): FigmaTokens {
  const tokens: FigmaTokens = {
    colors: [],
    spacing: [],
    typography: [],
    raw: rawTokenData,
  };

  if (!rawTokenData || typeof rawTokenData !== "object") return tokens;

  const responseData = rawTokenData as Record<string, unknown>;

  if (!Array.isArray(responseData.variables)) return tokens;

  for (const variable of responseData.variables as Record<string, unknown>[]) {
    extractVariableToken(variable, tokens);
  }

  return tokens;
}
