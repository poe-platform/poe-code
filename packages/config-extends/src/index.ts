export type {
  BaseLayer,
  ChainLayer,
  DataLayer,
  DocumentLayer,
  ParsedDocument,
  ResolvedDocument,
  ResolveOptions
} from "./types.js";
export type { DiscoveredBase } from "./discover.js";
export { findBase } from "./discover.js";
export { parseDocument } from "./parse.js";
export { mergeLayers } from "./merge.js";

export { resolve, resolveDocuments } from "./resolve.js";
export type { DocumentResolveOptions } from "./resolve.js";
export { resolvePromptDocument } from "./prompt-document.js";
export type {
  PromptDocumentBaseDocument,
  ResolvedPromptDocument,
  ResolvePromptDocumentInput
} from "./prompt-document.js";
