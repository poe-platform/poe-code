import {
  readFuseFile,
  writeFuseFile,
  removeFusePath,
  statFusePath,
  resolveFuseParent,
  rootFuseFileSystem
} from "@poe-platform/safe-fs/runtime-core";
import { FsError, type FuseFileSystem, type FuseEntry } from "@poe-platform/safe-fs/contracts";
import path from "node:path";
import { parse, stringify } from "yaml";
import { spawnSync as nodeSpawnSync } from "node:child_process";
import { isPlanMetaDocument } from "./discovery.js";
import { hasOwnErrorCode } from "./error-codes.js";
import { readSavedForLaterMetadata, writeSavedForLaterReason } from "./format.js";
import type { PlanFormat, PlanReadiness, SavedForLaterMetadata } from "./types.js";

const LATER_DIRECTORY = "later";

export async function setPlanReadiness(
  absolutePath: string,
  readiness: PlanReadiness,
  fs: FuseFileSystem
): Promise<void> {
  rejectPlanMetaDocument(absolutePath, "change readiness for");
  const parent = await resolveFuseParent(fs, absolutePath);
  let failed = false;
  try {
    fs = rootFuseFileSystem(fs, parent);
    const name = path.basename(absolutePath);
    const content = new TextDecoder().decode(await readFuseFile(fs, name, { noFollow: true }));
    const lowerPath = absolutePath.toLowerCase();
    if (lowerPath.endsWith(".yaml") || lowerPath.endsWith(".yml")) {
      const parsed = parse(content) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`${absolutePath}: plan YAML must contain an object`);
      }
      const metadata = parsed as Record<string, unknown>;
      metadata.readiness = readiness;
      await writeFuseFile(fs, name, new TextEncoder().encode(stringify(metadata)), {
        noFollow: true
      });
      return;
    }
    const lineBreak = content.startsWith("---\r\n") ? "\r\n" : "\n";
    const normalized = content.replaceAll("\r\n", "\n");
    const hasFrontmatter = normalized.startsWith("---\n");
    const closing = hasFrontmatter ? normalized.indexOf("\n---", 4) : -1;
    if (hasFrontmatter && closing === -1) {
      throw new Error(`${absolutePath}: missing YAML frontmatter end delimiter (---)`);
    }
    const parsed = parse(hasFrontmatter ? normalized.slice(4, closing) : "") as unknown;
    const metadata =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    metadata.readiness = readiness;
    const body = hasFrontmatter ? normalized.slice(closing + 4).replace(/^\n/, "") : normalized;
    const next = `---\n${stringify(metadata).trimEnd()}\n---\n${body}`;
    await writeFuseFile(fs, name, new TextEncoder().encode(next.replaceAll("\n", lineBreak)), {
      noFollow: true
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await parent.forget().catch((error: unknown) => {
      if (!failed) throw error;
    });
  }
}

/**
 * Guessing an editor is how this hangs: `vi` inherits stdio and waits for keystrokes
 * that never arrive when nobody configured an editor. Demand an explicit one, like
 * `utils config edit` and `memory edit` already do.
 */
export function resolveEditor(env: Record<string, string | undefined> = process.env): string {
  const editor = getOwnEnvValue(env, "VISUAL")?.trim() || getOwnEnvValue(env, "EDITOR")?.trim();
  if (editor === undefined || editor.length === 0) {
    throw new Error("Set $EDITOR or $VISUAL to edit plans.");
  }
  return editor;
}

export function editFile(
  absolutePath: string,
  options: {
    env?: Record<string, string | undefined>;
    spawnSync?: typeof nodeSpawnSync;
  } = {}
): void {
  const [editor, ...editorArgs] = parseEditorCommand(resolveEditor(options.env));
  const spawnSync = options.spawnSync ?? nodeSpawnSync;
  const result = spawnSync(editor!, [...editorArgs, absolutePath], { stdio: "inherit" });
  if (result?.error !== undefined) {
    throw result.error;
  }
  if (result?.status !== undefined && result.status !== null && result.status !== 0) {
    throw new Error(`Editor exited with status ${result.status}.`);
  }
}

export async function editPlan(
  absolutePath: string,
  options: {
    env?: Record<string, string | undefined>;
    spawnSync?: typeof nodeSpawnSync;
    fs: FuseFileSystem;
  }
): Promise<{ changed: boolean }> {
  const before = await readContent(absolutePath, options.fs);
  editFile(absolutePath, options);
  const after = await readContent(absolutePath, options.fs);
  return { changed: before !== after };
}

async function readContent(absolutePath: string, fs: FuseFileSystem): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await readFuseFile(fs, absolutePath, { noFollow: true }));
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
}

async function moveIntoPlanDirectory(
  absolutePath: string,
  directoryName: string,
  label: string,
  fs: FuseFileSystem
): Promise<string> {
  if (!fs.rename) throw new FsError("ENOTSUP");
  const directoryPath = path.join(path.dirname(absolutePath), directoryName);
  const destination = path.join(directoryPath, path.basename(absolutePath));
  const parent = await resolveFuseParent(fs, absolutePath);
  const name = new TextEncoder().encode(directoryName);
  let directory: FuseEntry | undefined,
    created = false,
    failed = false;
  try {
    try {
      directory = await fs.lookup(parent.ino, name);
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
      if (!fs.mkdir || !fs.rmdir) throw new FsError("ENOTSUP");
      directory = await fs.mkdir!(parent.ino, name, 0o777);
      created = true;
    }
    if (directory.attr.type === "symlink")
      throw new Error(`Refusing to move plan through symbolic link: ${directoryPath}`);
    if (directory.attr.type !== "directory")
      throw new Error(`Plan destination is not a directory: ${directoryPath}`);
    try {
      await fs.rename!(parent.ino, parent.name, directory.ino, parent.name, { noReplace: true });
    } catch (error) {
      if (hasErrorCode(error, "EEXIST"))
        throw new Error(`${label} destination already exists: ${destination}`, { cause: error });
      throw error;
    }
    return destination;
  } catch (error) {
    failed = true;
    if (created && directory?.attr.revision)
      await fs.rmdir!(parent.ino, name, { expected: directory.attr.revision }).catch(
        () => undefined
      );
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([
      ...(directory ? [fs.forget(directory.ino, 1)] : []),
      parent.forget()
    ]);
    if (!failed)
      await Promise.all(
        cleanup.map((result) =>
          result.status === "rejected" ? Promise.reject(result.reason) : undefined
        )
      );
  }
}

async function archiveSelectedPlan(
  entry: Pick<{ absolutePath: string }, "absolutePath">,
  fs: FuseFileSystem
): Promise<string> {
  rejectPlanMetaDocument(entry.absolutePath, "archive");
  return moveIntoPlanDirectory(entry.absolutePath, "archive", "Archive", fs);
}

export async function unarchivePlan(
  entry: Pick<{ absolutePath: string }, "absolutePath">,
  fs: FuseFileSystem
): Promise<string> {
  rejectPlanMetaDocument(entry.absolutePath, "unarchive");
  const archiveDir = path.dirname(entry.absolutePath);
  if (path.basename(archiveDir) !== "archive") {
    throw new Error(`Plan is not archived: ${entry.absolutePath}`);
  }
  return moveOutOfPlanDirectory(entry.absolutePath, "Unarchive", fs);
}

export async function savePlanForLater(
  entry: Pick<
    {
      absolutePath: string;
      format: PlanFormat;
      savedForLater?: SavedForLaterMetadata;
    },
    "absolutePath" | "format" | "savedForLater"
  >,
  fs: FuseFileSystem,
  options: { reason?: string } = {}
): Promise<string> {
  const reason = entry.savedForLater?.reason?.trim() || options.reason?.trim();
  if (!reason) {
    throw new Error("Save-for-later reason is required.");
  }

  const parent = await resolveFuseParent(fs, entry.absolutePath);
  let failed = false;
  try {
    fs = rootFuseFileSystem(fs, parent);
    const name = path.basename(entry.absolutePath);
    const laterDir = LATER_DIRECTORY;
    const savedPath = path.join(laterDir, path.basename(entry.absolutePath));
    await rejectSymbolicLink(laterDir, fs, "save plan for later through");
    await rejectExistingDestination(savedPath, "Save-for-later", fs);

    const content = new TextDecoder().decode(await readFuseFile(fs, name, { noFollow: true }));
    const currentMetadata = readSavedForLaterMetadata(content, entry.absolutePath);
    const nextContent = currentMetadata?.reason
      ? content
      : writeSavedForLaterReason(content, entry.absolutePath, reason);
    if (nextContent !== content) {
      await writeFuseFile(fs, name, new TextEncoder().encode(nextContent), { noFollow: true });
    }

    await moveIntoPlanDirectory(name, LATER_DIRECTORY, "Save-for-later", fs);
    return path.join(path.dirname(entry.absolutePath), LATER_DIRECTORY, name);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await parent.forget().catch((error: unknown) => {
      if (!failed) throw error;
    });
  }
}

export async function restorePlanFromLater(
  entry: Pick<{ absolutePath: string }, "absolutePath">,
  fs: FuseFileSystem
): Promise<string> {
  const laterDir = path.dirname(entry.absolutePath);
  if (path.basename(laterDir) !== LATER_DIRECTORY) {
    throw new Error(`Plan is not saved for later: ${entry.absolutePath}`);
  }

  return moveOutOfPlanDirectory(entry.absolutePath, "Restore", fs);
}

async function moveOutOfPlanDirectory(
  absolutePath: string,
  label: string,
  fs: FuseFileSystem
): Promise<string> {
  if (!fs.rename) throw new FsError("ENOTSUP");
  const directoryPath = path.dirname(absolutePath);
  const destination = path.join(path.dirname(directoryPath), path.basename(absolutePath));
  const parent = await resolveFuseParent(fs, directoryPath);
  let directory: FuseEntry | undefined,
    failed = false;
  try {
    directory = await fs.lookup(parent.ino, parent.name);
    if (directory.attr.type === "symlink")
      throw new Error(`Refusing to move plan through symbolic link: ${directoryPath}`);
    if (directory.attr.type !== "directory")
      throw new Error(`Plan source is not a directory: ${directoryPath}`);
    const name = new TextEncoder().encode(path.basename(absolutePath));
    try {
      await fs.rename!(directory.ino, name, parent.ino, name, { noReplace: true });
    } catch (error) {
      if (hasErrorCode(error, "EEXIST"))
        throw new Error(`${label} destination already exists: ${destination}`, { cause: error });
      throw error;
    }
    return destination;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([
      ...(directory ? [fs.forget(directory.ino, 1)] : []),
      parent.forget()
    ]);
    if (!failed)
      await Promise.all(
        cleanup.map((result) =>
          result.status === "rejected" ? Promise.reject(result.reason) : undefined
        )
      );
  }
}

async function rejectExistingDestination(
  destinationPath: string,
  label: string,
  fs: FuseFileSystem
): Promise<void> {
  try {
    await statFusePath(fs, destinationPath, { followFinal: false });
    throw new Error(`${label} destination already exists: ${destinationPath}`);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      throw error;
    }
  }
}

function rejectPlanMetaDocument(absolutePath: string, action: string): void {
  if (isPlanMetaDocument(absolutePath)) {
    throw new Error(`Refusing to ${action} plan directory README: ${absolutePath}`);
  }
}

async function rejectSymbolicLink(
  targetPath: string,
  fs: FuseFileSystem,
  action = "archive plan through"
): Promise<void> {
  try {
    if ((await statFusePath(fs, targetPath, { followFinal: false })).type === "symlink") {
      throw new Error(`Refusing to ${action} symbolic link: ${targetPath}`);
    }
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return;
    }
    throw error;
  }
}

function getOwnEnvValue(env: Record<string, string | undefined>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : undefined;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return hasOwnErrorCode(error, code);
}

function isCommandWhitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\n" || character === "\r";
}

function parseEditorCommand(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escaping = false;
  let hasToken = false;

  for (const character of command) {
    if (escaping) {
      current += character;
      escaping = false;
      hasToken = true;
      continue;
    }

    if (character === "\\") {
      escaping = true;
      hasToken = true;
      continue;
    }

    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
      } else {
        current += character;
        hasToken = true;
      }
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      hasToken = true;
      continue;
    }

    if (isCommandWhitespace(character)) {
      if (hasToken) {
        parts.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += character;
    hasToken = true;
  }

  if (escaping) {
    current += "\\";
  }

  if (hasToken) {
    parts.push(current);
  }

  return parts;
}

export { archiveSelectedPlan as archivePlan };

export async function deletePlan(
  entry: Pick<{ absolutePath: string }, "absolutePath">,
  fs: FuseFileSystem
): Promise<void> {
  rejectPlanMetaDocument(entry.absolutePath, "delete");
  await removeFusePath(fs, entry.absolutePath);
}
