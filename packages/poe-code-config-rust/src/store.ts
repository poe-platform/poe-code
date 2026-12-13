import type { FuseFileSystem, FsOptions } from "@poe-platform/safe-fs/contracts";
import {
  readFuseFile,
  mkdirFusePath,
  statFusePath,
  writeFuseFile,
  removeFusePath,
  renameFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { types } from "node:util";
import { native } from "./native.js";
import { documentPolicy } from "./document-host.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveDocuments } from "./extends/index.js";
import { createTimestamp, isNotFound } from "./filesystem.js";
import { hasOwnErrorCode } from "./errors.js";
import type { ConfigDocument } from "./types.js";

export async function readDocument(
  fs: FuseFileSystem,
  filePath: string,
  options: FsOptions = {}
): Promise<ConfigDocument> {
  await assertConfigPathSafe(fs, filePath, options);
  const document = await readStoredDocument(fs, filePath, true, options);
  return document.data;
}

export async function readDocumentReadonly(
  fs: FuseFileSystem,
  filePath: string,
  options: FsOptions = {}
): Promise<ConfigDocument> {
  await assertConfigPathSafe(fs, filePath, options);
  const document = await readStoredDocument(fs, filePath, false, options);
  return document.data;
}

export async function writeScope(
  fs: FuseFileSystem,
  filePath: string,
  scope: string,
  values: Record<string, unknown>,
  options: FsOptions = {}
): Promise<void> {
  const document = await readDocument(fs, filePath, options);
  const normalizedValues = normalizeScopeValues(values);

  if (Object.keys(normalizedValues).length === 0) {
    delete document[scope];
  } else {
    defineDataProperty(document, scope, normalizedValues);
  }

  await writeDocument(fs, filePath, document, options);
}

export async function readMergedDocument(
  fs: FuseFileSystem,
  globalPath: string,
  projectPath?: string,
  options: FsOptions = {}
): Promise<ConfigDocument> {
  return readMergedStoredDocument(fs, globalPath, projectPath, true, options);
}

export async function readMergedDocumentReadonly(
  fs: FuseFileSystem,
  globalPath: string,
  projectPath?: string,
  options: FsOptions = {}
): Promise<ConfigDocument> {
  return readMergedStoredDocument(fs, globalPath, projectPath, false, options);
}

async function readMergedStoredDocument(
  fs: FuseFileSystem,
  globalPath: string,
  projectPath: string | undefined,
  recoverInvalid: boolean,
  options: FsOptions = {}
): Promise<ConfigDocument> {
  await assertConfigPathSafe(fs, globalPath, options);
  const globalDocument = await readStoredDocument(fs, globalPath, recoverInvalid, options);
  if (!projectPath || projectPath === globalPath) {
    return globalDocument.data;
  }

  await assertConfigPathSafe(fs, projectPath, options);
  const projectDocument = await readStoredDocument(fs, projectPath, recoverInvalid, options);
  const resolved = await resolveDocuments(
    [
      {
        source: "project",
        filePath: projectPath,
        content: projectDocument.content
      },
      {
        source: "base",
        path: path.dirname(globalPath)
      }
    ],
    {
      readDocument: async (filePath) =>
        filePath === globalPath
          ? globalDocument.content
          : new TextDecoder("utf-8", { ignoreBOM: true }).decode(
              await readFuseFile(fs, filePath, options)
            ),
      autoExtend: true
    }
  );

  return normalizeDocument(resolved.data);
}

async function readStoredDocument(
  fs: FuseFileSystem,
  filePath: string,
  recoverInvalid = true,
  options: FsOptions = {}
): Promise<{ content: string; data: ConfigDocument }> {
  try {
    const raw = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await readFuseFile(fs, filePath, options)
    );
    return await parseStoredDocument(fs, filePath, raw, recoverInvalid, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (isNotFound(error)) {
      return {
        content: EMPTY_DOCUMENT,
        data: {}
      };
    }

    throw error;
  }
}

async function parseStoredDocument(
  fs: FuseFileSystem,
  filePath: string,
  raw: string,
  recoverInvalid: boolean,
  options: FsOptions = {}
): Promise<{ content: string; data: ConfigDocument }> {
  try {
    return {
      content: raw,
      data: parseDocumentData(raw)
    };
  } catch (error) {
    if (error instanceof SyntaxError) {
      if (!recoverInvalid) {
        throw error;
      }
      await recoverInvalidDocument(fs, filePath, raw, options);
      return {
        content: EMPTY_DOCUMENT,
        data: {}
      };
    }
    throw error;
  }
}

const parseIntrinsics = [
  JSON.parse,
  Object.entries,
  Object.keys,
  Object.defineProperty,
  Array.isArray
] as const;
const hasNativeParseIntrinsics = parseIntrinsics.every(
  (fn) => !types.isProxy(fn) && Function.prototype.toString.call(fn).includes("[native code]")
);
function parseDocumentData(raw: string): ConfigDocument {
  if (
    hasNativeParseIntrinsics &&
    JSON.parse === parseIntrinsics[0] &&
    Object.entries === parseIntrinsics[1] &&
    Object.keys === parseIntrinsics[2] &&
    Object.defineProperty === parseIntrinsics[3] &&
    Array.isArray === parseIntrinsics[4]
  ) {
    const document = native.configParseStored(raw);
    if (document !== null) return document;
  }
  // Preserve native SyntaxError diagnostics, host parse hooks and deep valid JSON.
  return normalizeDocument(JSON.parse(raw));
}

function normalizeDocument(value: unknown): ConfigDocument {
  return documentPolicy("normalize", value);
}
function normalizeScopeValues(value: unknown): Record<string, unknown> {
  return documentPolicy("scope", value);
}
function defineDataProperty(object: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(object, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true
  });
}

export async function writeDocument(
  fs: FuseFileSystem,
  filePath: string,
  document: ConfigDocument,
  options: FsOptions = {}
): Promise<void> {
  await assertConfigPathSafe(fs, filePath, options);
  await mkdirFusePath(fs, path.dirname(filePath), { ...options, recursive: true });
  await assertConfigPathSafe(fs, filePath, options);
  await writeFileAtomically(fs, filePath, `${JSON.stringify(document, null, 2)}\n`, options);
}

async function recoverInvalidDocument(
  fs: FuseFileSystem,
  filePath: string,
  content: string,
  options: FsOptions = {}
): Promise<void> {
  await assertConfigPathSafe(fs, filePath, options);
  await mkdirFusePath(fs, path.dirname(filePath), { ...options, recursive: true });
  await assertConfigPathSafe(fs, filePath, options);
  await writeInvalidBackup(fs, filePath, content, options);
  await writeFileAtomically(fs, filePath, EMPTY_DOCUMENT, options);
}

export async function assertConfigPathSafe(
  fs: FuseFileSystem,
  filePath: string,
  options: FsOptions = {}
): Promise<void> {
  for (const target of [path.dirname(filePath), filePath]) {
    try {
      if ((await statFusePath(fs, target, { ...options, followFinal: false })).type === "symlink") {
        throw new Error(`Refusing configuration access through symbolic link: ${target}`);
      }
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
}

function createInvalidBackupPath(filePath: string): string {
  const directory = path.dirname(filePath);
  const baseName = path.basename(filePath);
  return path.join(directory, `${baseName}.invalid-${createTimestamp()}.json`);
}

async function writeInvalidBackup(
  fs: FuseFileSystem,
  filePath: string,
  content: string,
  options: FsOptions = {}
): Promise<void> {
  const backupPath = createInvalidBackupPath(filePath);
  const backupStem = backupPath.slice(0, -".json".length);

  for (let suffix = 0; ; suffix += 1) {
    const candidate = suffix === 0 ? backupPath : `${backupStem}-${suffix}.json`;

    try {
      await writeFuseFile(fs, candidate, new TextEncoder().encode(content), {
        ...options,
        flag: "wx"
      });
      return;
    } catch (error) {
      if (!isAlreadyExists(error)) {
        await removeFusePath(fs, candidate).catch(() => undefined);
        throw error;
      }
    }
  }
}

async function writeFileAtomically(
  fs: FuseFileSystem,
  filePath: string,
  content: string,
  options: FsOptions = {}
): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let tempCreated = false;

  try {
    await writeFuseFile(fs, tempPath, new TextEncoder().encode(content), {
      ...options,
      flag: "wx"
    });
    tempCreated = true;
    await renameFusePath(fs, tempPath, filePath, options);
  } catch (error) {
    if (tempCreated || !isAlreadyExists(error)) {
      await removeFusePath(fs, tempPath).catch(() => undefined);
    }
    throw error;
  }
}

function isAlreadyExists(error: unknown): boolean {
  return hasOwnErrorCode(error, "EEXIST");
}

export function resolveConfigPath(homeDir: string): string {
  return path.join(homeDir, ".poe-code", "config.json");
}

export function resolveServicesConfigPath(homeDir: string): string {
  return path.join(homeDir, ".config", "poe-code", "services.json");
}

export function resolveProjectConfigPath(cwd: string): string {
  return path.join(cwd, ".poe-code", "config.json");
}

const EMPTY_DOCUMENT = `${JSON.stringify({}, null, 2)}\n`;
