/**
 * Figma URL parser.
 *
 * Extracts the file key and node ID from a Figma design URL.
 * Handles both the modern `/design/` path and the legacy `/file/` path,
 * plus URL-encoded and hyphen-separated node IDs.
 *
 * Supported formats:
 *   https://www.figma.com/design/FILE_KEY/Name?node-id=1-2
 *   https://www.figma.com/file/FILE_KEY/Name?node-id=1:2
 *   https://www.figma.com/design/FILE_KEY/Name?node-id=1%3A2
 */

/** Parts extracted from a parsed Figma design URL */
export interface FigmaUrlParts {
  /** The Figma file key (alphanumeric string in the URL path) */
  fileKey: string;
  /** The Figma node ID, normalised to colon format (e.g. "1:2") */
  nodeId: string;
  /** Optional decoded file name from the URL path */
  fileName?: string;
}

/** Regex that matches /design/FILE_KEY/... or /file/FILE_KEY/... paths */
const FIGMA_PATH_PATTERN = /\/(?:design|file)\/([^/]+)\/?([^/]*)/;

/**
 * Parse a Figma design URL into its constituent parts.
 *
 * @param url - The full Figma design URL to parse
 * @returns Parsed `FigmaUrlParts` or `null` if the URL is not a valid Figma URL
 */
export function parseFigmaUrl(url: string): FigmaUrlParts | null {
  try {
    const parsedUrl = new URL(url);
    const pathMatch = parsedUrl.pathname.match(FIGMA_PATH_PATTERN);

    if (!pathMatch) return null;

    const fileKey = pathMatch[1];
    const fileName = pathMatch[2]
      ? decodeURIComponent(pathMatch[2])
      : undefined;

    const rawNodeId =
      parsedUrl.searchParams.get("node-id") ??
      parsedUrl.searchParams.get("nodeId") ??
      "";

    // Normalise: "1-2" → "1:2", "1%3A2" → "1:2"
    const nodeId = decodeURIComponent(rawNodeId).replace(/-/g, ":");

    return { fileKey, nodeId, fileName };
  } catch {
    return null;
  }
}
