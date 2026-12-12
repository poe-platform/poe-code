import { openDefaultFileSystem } from "#config-extends-filesystem";
import type { FuseFileSystem, ResolvedFusePath } from "@poe-platform/safe-fs/contracts";
import { readFuseFile, resolveFusePath, rootFuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
import { path } from "./paths.js";
import { hasOwnErrorCode } from "./error-codes.js";
import { resolveDocuments } from "./resolve.js";

export interface PromptDocumentBaseDocument {
  filePath: string;
  content: string;
}

export interface ResolvePromptDocumentInput {
  cwd: string;
  filePath: string;
  content?: string;
  optional?: boolean;
  basePaths?: readonly string[];
  baseDocuments?: readonly PromptDocumentBaseDocument[];
  variables?: Record<string, unknown>;
  validate?: boolean;
  fs?: FuseFileSystem;
}

export interface ResolvedPromptDocument {
  template: string;
  prompt: string;
  metadata: Record<string, unknown>;
  sources: Record<string, string>;
  source: string;
  chain: string[];
}

export async function resolvePromptDocument(
  input: ResolvePromptDocumentInput
): Promise<ResolvedPromptDocument> {
  const cwd = path.resolve(input.cwd);
  const filePath = path.resolve(cwd, input.filePath);
  assertInsideRoot(filePath, cwd, "Prompt document path must remain inside cwd");
  const baseDocuments = (input.baseDocuments ?? []).map((document) => ({
    filePath: requireAbsolutePath(document.filePath, "Prompt document base document paths"),
    content: document.content
  }));
  const basePaths = [
    ...(input.basePaths ?? []).map((basePath) =>
      requireAbsolutePath(basePath, "Prompt document base paths")
    ),
    ...baseDocuments.map(({ filePath: baseFilePath }) => path.dirname(baseFilePath))
  ];
  const fs = input.fs ?? await openDefaultFileSystem("/");
  const roots = [cwd, ...basePaths];
  const retained = new Map<string, Promise<ResolvedFusePath>>();
  const documents = new Map(baseDocuments.map(document => [document.filePath, document.content]));
  const readDocument = async (filePath: string): Promise<string> => {
    const absolute = path.resolve(filePath);
    const rootPath = roots.find(root => isInsideRoot(absolute, root));
    if (rootPath === undefined) throw new Error(`Prompt document path escapes configured root: ${filePath}`);
    const content = documents.get(absolute);
    if (content !== undefined) return content;
    let acquisition = retained.get(rootPath);
    if (!acquisition) {
      acquisition = resolveFusePath(fs, rootPath);
      retained.set(rootPath, acquisition);
    }
    const root = await acquisition;
    try {
      return new TextDecoder().decode(await readFuseFile(rootFuseFileSystem(fs, root),
        "/" + path.relative(rootPath, absolute)));
    } catch (error) {
      if (hasOwnErrorCode(error, "EACCES")) throw new Error(`Prompt document path escapes configured root: ${filePath}`, { cause: error });
      throw error;
    }
  };
  let failed = false;
  let failure: unknown;
  let result!: ResolvedPromptDocument;
  try {
    let content = input.content;
    if (content === undefined) {
      try { content = await readDocument(filePath); }
      catch (error) {
        if (!input.optional || !hasOwnErrorCode(error, "ENOENT")) throw error;
        content = "---\nextends: true\n---\n";
      }
    }
    const chain = [
      { source: "document", filePath, content },
      ...basePaths.map((basePath, index) => ({ source: `base-${index + 1}`, path: basePath }))
    ];
    const composed = await resolveDocuments(chain, { readDocument });
    const rendered = await resolveDocuments(chain, {
      readDocument,
      view: input.variables ?? {},
      validate: input.validate ?? true
    });
    const template = requirePrompt(getOwnEntry(composed.data, "prompt"), filePath);
    const prompt = requirePrompt(getOwnEntry(rendered.data, "prompt"), filePath);
    const { prompt: _ignored, ...metadata } = rendered.data;
    void _ignored;
    result = { template, prompt, metadata, sources: rendered.sources, source: filePath, chain: rendered.chain };
  } catch (error) {
    failed = true;
    failure = error;
  }
  const acquisitions = await Promise.allSettled(retained.values());
  const cleaned = await Promise.allSettled(acquisitions.flatMap(result => result.status === "fulfilled" ? [result.value.forget()] : []));
  if (!input.fs) cleaned.push(...await Promise.allSettled([Promise.resolve().then(() => fs.destroy())]));
  if (failed) throw failure;
  const cleanupFailure = cleaned.find(result => result.status === "rejected");
  if (cleanupFailure?.status === "rejected") throw cleanupFailure.reason;
  return result;
}

function requireAbsolutePath(filePath: string, label: string): string {
  if (!path.isAbsolute(filePath)) {
    throw new Error(`${label} must be absolute: ${filePath}`);
  }
  return path.resolve(filePath);
}

function assertInsideRoot(filePath: string, root: string, message: string): void {
  if (!isInsideRoot(filePath, root)) {
    throw new Error(`${message}: ${filePath}`);
  }
}

function isInsideRoot(filePath: string, root: string): boolean {
  const relativePath = path.relative(path.resolve(root), path.resolve(filePath));
  return (
    relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath))
  );
}

function requirePrompt(value: unknown, filePath: string): string {
  if (typeof value !== "string") {
    throw new Error(`Prompt document does not resolve to a Markdown prompt: ${filePath}`);
  }
  return value;
}

function getOwnEntry(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}
