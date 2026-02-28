export { buildScopingGraph } from "./tools/scoping-agent/graph.js";
export { createServer } from "./server.js";
export { loadConfig } from "./config.js";
export type { Config } from "./config.js";

export { callStorybookTool, listStorybookTools, closeStorybookClient } from "./storybook/client.js";
export { callFigmaTool, listFigmaTools, closeFigmaClient } from "./figma/client.js";
export { parseTokens } from "./figma/tokens.js";
export type { FigmaTokens, ColorToken, SpacingToken, TypographyToken } from "./figma/tokens.js";
export type { ComponentContext } from "./tools/context-tools.js";
export type { DesignScopeResult, ScopedComponent } from "./tools/scoping-types.js";
export type {
  AgentState,
  ComponentStatus,
  ComponentEstimate,
  Resolution,
  StorybookMode,
  ComponentInfo,
  MatchedComponent,
  InteractResult,
  ScopedBuildSpec,
  StuckResult,
} from "./tools/scoping-types.js";
export {
  extractComponentsFromTree,
  normalizeComponentName,
} from "./tools/scoping-agent/component-extractor.js";

export { parseFigmaUrl } from "./figma/url.js";
export type { FigmaUrlParts } from "./figma/url.js";

export { scanStories } from "./storybook/scanner.js";
export type { StoryFile } from "./storybook/scanner.js";
export { parseStoryFile } from "./storybook/parser.js";
export type { StoryMetadata, StoryVariant, ArgType } from "./storybook/parser.js";
