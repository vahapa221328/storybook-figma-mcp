/**
 * Storybook story file scanner.
 *
 * Discovers all story files matching a glob pattern in a given root directory.
 * Used by the built-in fallback server when no external Storybook MCP is running.
 *
 * Glob pattern covers all common story file extensions across frameworks:
 *   TypeScript / JavaScript (.stories.ts, .stories.tsx, .stories.js, .stories.jsx)
 *   Vue (.stories.vue)
 *   Svelte (.stories.svelte)
 */
import { glob } from "glob";
import path from "path";

/** Default glob pattern that finds stories for any supported framework */
const DEFAULT_STORY_PATTERN =
  "**/*.stories.{ts,tsx,js,jsx,vue,svelte}";

/** Directories to always exclude from story scanning */
const EXCLUDED_DIRECTORIES = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.next/**",
  "**/.nuxt/**",
];

/** Metadata about a discovered story file */
export interface StoryFile {
  /** Absolute path to the story file */
  path: string;
  /** Path relative to the root scan directory */
  relativePath: string;
  /** PascalCase component name derived from the file name */
  componentName: string;
  /** Slash-separated title derived from the directory structure */
  title: string;
}

/**
 * Derive a PascalCase component name from a story file path.
 *
 * Strips the `.stories.*` suffix and converts kebab/snake/space case to PascalCase.
 * Example: `my-button.stories.tsx` → `MyButton`
 *
 * @param filePath - Relative or absolute path to the story file
 * @returns PascalCase component name
 */
function deriveComponentName(filePath: string): string {
  const baseName = path.basename(filePath).replace(/\.stories\.[^.]+$/, "");
  return baseName
    .split(/[-_\s]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/**
 * Derive a slash-separated story title from the file's directory structure.
 *
 * Each directory segment and the file name are converted to PascalCase.
 * Example: `src/ui/my-button.stories.tsx` (root: `src`) → `Ui/MyButton`
 *
 * @param absolutePath - Absolute path to the story file
 * @param rootDir      - Root directory used as the base for the relative title
 * @returns Slash-separated title string
 */
function deriveTitleFromPath(absolutePath: string, rootDir: string): string {
  const relativePath = path.relative(rootDir, absolutePath);

  return relativePath
    .replace(/\.stories\.[^.]+$/, "")
    .split(path.sep)
    .filter((segment) => segment !== "." && segment !== "..")
    .map((segment) =>
      segment
        .split(/[-_\s]+/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join("")
    )
    .join("/");
}

/**
 * Scan a directory for Storybook story files.
 *
 * @param rootDir - Root directory to search from (typically `./src`)
 * @param pattern - Glob pattern for story files (defaults to `DEFAULT_STORY_PATTERN`)
 * @returns Array of `StoryFile` descriptors for all matched files
 */
export async function scanStories(
  rootDir: string,
  pattern: string = DEFAULT_STORY_PATTERN
): Promise<StoryFile[]> {
  const matchedPaths = await glob(pattern, {
    cwd: rootDir,
    absolute: false,
    ignore: EXCLUDED_DIRECTORIES,
  });

  return matchedPaths.map((relativePath) => {
    const absolutePath = path.resolve(rootDir, relativePath);
    return {
      path: absolutePath,
      relativePath,
      componentName: deriveComponentName(relativePath),
      title: deriveTitleFromPath(absolutePath, rootDir),
    };
  });
}
