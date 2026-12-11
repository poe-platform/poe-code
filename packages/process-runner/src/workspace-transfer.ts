import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile, removeFusePath, renameFusePath, statFusePath, resolveFuseParent, openFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { BytePath } from "@poe-platform/safe-fs/contracts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { posixPath } from "@poe-platform/safe-fs/contracts";
import type { FuseFileSystem, FuseStat } from "@poe-platform/safe-fs/contracts";
import { openDefaultFileSystem } from "#transfer-filesystem";
import type { DownloadResult, UploadResult } from "./types.js";

const path = { ...posixPath, resolve: (...parts: string[]) => posixPath.resolve(globalThis.process?.cwd?.() ?? "/", ...parts) };

export type { DownloadResult, UploadResult } from "./types.js";

export interface WorkspaceTransferEnv {
  cwd: string;
  uploadDir: string;
  workspaceDir?: string;
  fs?: FuseFileSystem;
  remoteFs?: FuseFileSystem;
}

export interface WorkspaceTransferOptions {
  runner?: WorkspaceTransferRunnerOptions;
  uploadMaxFileMb?: number;
  workspaceExclude?: string[];
  warn?: (message: string) => void;
}

export interface WorkspaceTransferRunnerOptions {
  upload_max_file_mb?: number;
  workspace?: { exclude?: string[] };
}

export interface WorkspaceDownloadOptions {
  conflictPolicy: "refuse" | "overwrite";
}

interface UploadedFileState {
  hash: string;
  uploaded: boolean;
}

interface FileEntry {
  path: string;
  absolutePath: string;
  bytes: number;
  content: Uint8Array;
}

interface IgnoreRule {
  pattern: string;
  negate: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  basePath: string;
}

const uploadState = new WeakMap<object, Map<string, UploadedFileState>>();

export async function uploadWorkspace(
  env: WorkspaceTransferEnv,
  opts: WorkspaceTransferOptions
): Promise<UploadResult> {
  const localFs = env.fs ?? await openDefaultFileSystem("/");
  let failed = false;
  try {
  const remoteFs = env.remoteFs ?? localFs;
  const workspaceDir = env.workspaceDir ?? "/workspace";
  const maxBytes = resolveUploadMaxBytes(opts);
  const warn = opts.warn ?? console.warn;
  const state = new Map<string, UploadedFileState>();
  const poeCodeIgnore = await readIgnoreFile(localFs, env.cwd, ".poe-code-ignore", false);
  const workspaceExclude = parseIgnoreLines(
    [".git/", ...(opts.runner?.workspace?.exclude ?? []), ...(opts.workspaceExclude ?? [])],
    false
  );
  const allFiles = await listFiles(localFs, env.cwd, {
    excludedDirectories: [...poeCodeIgnore, ...workspaceExclude]
  });
  const gitignore = await readGitignoreRules(localFs, env.cwd, allFiles);
  const entries: FileEntry[] = [];
  const skipped: UploadResult["skipped"] = [];

  for (const file of allFiles) {
    if (
      isIgnoredByGit(file.path, gitignore) ||
      isIgnoredAdditively(file.path, poeCodeIgnore) ||
      isIgnoredAdditively(file.path, workspaceExclude)
    ) {
      continue;
    }

    const content = await readFuseFile(localFs, file.absolutePath);
    const bytes = content.byteLength;
    state.set(file.path, {
      hash: hashUint8Array(content),
      uploaded: false
    });

    if (bytes > maxBytes) {
      skipped.push({ path: file.path, bytes, reason: "max_size" });
      warn(`Skipping ${file.path}: ${bytes} bytes exceeds upload_max_file_mb.`);
      continue;
    }

    entries.push({ ...file, bytes, content });
    state.set(file.path, {
      hash: hashUint8Array(content),
      uploaded: true
    });
  }

  const stagedWorkspaceDir = `${workspaceDir}.upload-tmp`;
  const priorWorkspaceDir = `${workspaceDir}.upload-backup`;
  const archivePath = path.join(env.uploadDir, "workspace.tar");
  const stagedArchivePath = `${archivePath}.upload-tmp`;
  await removeFusePath(remoteFs, stagedWorkspaceDir, { recursive: true, force: true });
  await removeFusePath(remoteFs, priorWorkspaceDir, { recursive: true, force: true });
  let hadWorkspace = false;
  try {
    await mkdirFusePath(remoteFs, stagedWorkspaceDir, { recursive: true });
    await mkdirFusePath(remoteFs, env.uploadDir, { recursive: true });
    await writeFuseFile(remoteFs, stagedArchivePath, createTar(entries));

    for (const entry of entries) {
      const remotePath = path.join(stagedWorkspaceDir, entry.path);
      await mkdirFusePath(remoteFs, path.dirname(remotePath), { recursive: true });
      await writeFuseFile(remoteFs, remotePath, entry.content);
    }

    hadWorkspace = (await statIfExists(remoteFs, workspaceDir)) !== null;
    if (hadWorkspace) {
      await renameFusePath(remoteFs, workspaceDir, priorWorkspaceDir);
    }
    await renameFusePath(remoteFs, stagedWorkspaceDir, workspaceDir);
    await renameFusePath(remoteFs, stagedArchivePath, archivePath);
    await removeFusePath(remoteFs, priorWorkspaceDir, { recursive: true, force: true });
  } catch (error) {
    if ((await statIfExists(remoteFs, workspaceDir)) === null && hadWorkspace) {
      await renameFusePath(remoteFs, priorWorkspaceDir, workspaceDir).catch(() => undefined);
    }
    await removeFusePath(remoteFs, stagedWorkspaceDir, { recursive: true, force: true }).catch(() => undefined);
    await removeFusePath(remoteFs, stagedArchivePath, { force: true }).catch(() => undefined);
    throw error;
  }

  uploadState.set(env, state);

  return {
    files: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    skipped
  };
  } catch (error) { failed = true; throw error; }
  finally { if (!env.fs) await localFs.destroy().catch(error => { if (!failed) throw error; }); }
}

export async function downloadWorkspace(
  env: WorkspaceTransferEnv,
  opts: WorkspaceDownloadOptions
): Promise<DownloadResult> {
  const localFs = env.fs ?? await openDefaultFileSystem("/");
  let failed = false;
  try {
  const remoteFs = env.remoteFs ?? localFs;
  const workspaceDir = env.workspaceDir ?? "/workspace";
  const state = uploadState.get(env) ?? new Map<string, UploadedFileState>();
  const remoteFiles = await listFilesIfExists(remoteFs, workspaceDir, { rejectSymlinks: true });
  const remotePaths = new Set(remoteFiles.map((file) => file.path));
  const conflicts: DownloadResult["conflicts"] = [];
  let files = 0;
  let bytes = 0;

  for (const remoteFile of remoteFiles) {
    const remoteContent = await readFuseFile(remoteFs, remoteFile.absolutePath);
    const localPath = path.join(env.cwd, remoteFile.path);
    await assertSafeLocalDownloadPath(localFs, env.cwd, localPath);
    const conflict = await isDownloadConflict(
      localFs,
      localPath,
      remoteFile.path,
      remoteContent,
      state
    );

    if (conflict && opts.conflictPolicy === "refuse") {
      conflicts.push({ path: remoteFile.path, reason: "local_modified" });
      continue;
    }

    await writeFileAtomically(localFs, env.cwd, localPath, remoteContent, ".download-tmp");
    state.set(remoteFile.path, {
      hash: hashUint8Array(remoteContent),
      uploaded: true
    });
    files += 1;
    bytes += remoteContent.length;
  }

  for (const [relativePath, fileState] of state) {
    if (!fileState.uploaded || remotePaths.has(relativePath)) {
      continue;
    }

    const localPath = path.join(env.cwd, relativePath);
    await assertSafeLocalDownloadPath(localFs, env.cwd, localPath);
    const localContent = await readFileIfExists(localFs, localPath);
    if (localContent === null) {
      continue;
    }

    if (opts.conflictPolicy === "refuse" && hashUint8Array(localContent) !== fileState.hash) {
      conflicts.push({ path: relativePath, reason: "local_modified" });
      continue;
    }

    await removeFusePath(localFs, localPath, { force: true });
  }

  return { files, bytes, conflicts };
  } catch (error) { failed = true; throw error; }
  finally { if (!env.fs) await localFs.destroy().catch(error => { if (!failed) throw error; }); }
}

function resolveUploadMaxBytes(opts: WorkspaceTransferOptions): number {
  const uploadMaxFileMb = opts.uploadMaxFileMb ?? opts.runner?.upload_max_file_mb ?? 100;
  if (!Number.isFinite(uploadMaxFileMb) || uploadMaxFileMb <= 0) {
    throw new Error("runner.upload_max_file_mb must be a finite positive number.");
  }
  return uploadMaxFileMb * 1024 * 1024;
}

async function listFilesIfExists(
  fs: FuseFileSystem,
  root: string,
  options: { rejectSymlinks?: boolean } = {}
): Promise<Omit<FileEntry, "content">[]> {
  try {
    return await listFiles(fs, root, options);
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }
}

async function listFiles(
  fs: FuseFileSystem,
  root: string,
  options: { rejectSymlinks?: boolean; excludedDirectories?: IgnoreRule[] } = {}
): Promise<Omit<FileEntry, "content">[]> {
  const result: Omit<FileEntry, "content">[] = [];

  async function visit(dir: string): Promise<void> {
    const dirents = await readFuseDirectory(fs, dir);
    for (const dirent of dirents.sort((left, right) => new TextDecoder().decode(left.name).localeCompare(new TextDecoder().decode(right.name)))) {
      const absolutePath = path.join(dir, new TextDecoder().decode(dirent.name));
      if (options.rejectSymlinks === true && dirent.type === "symlink") {
        throw new Error("Workspace download must not follow symbolic links.");
      }
      if (dirent.type === "directory") {
        const relativePath = toRelativePath(root, absolutePath);
        // Only prune rules that exclude every descendant; anchored file patterns
        // can match a directory's name without matching its contents.
        if (options.excludedDirectories?.some(rule => rule.directoryOnly
          ? matchesGitRule(relativePath, rule, "directory")
          : !rule.anchored && !rule.pattern.includes("/") && matchesRule(relativePath, rule))) {
          continue;
        }
        await visit(absolutePath);
        continue;
      }
      if (dirent.type !== "file") {
        continue;
      }

      const stats = await statFusePath(fs, absolutePath);
      result.push({
        path: toRelativePath(root, absolutePath),
        absolutePath,
        bytes: Number(stats.size)
      });
    }
  }

  await visit(root);
  return result;
}

async function readIgnoreFile(
  fs: FuseFileSystem,
  cwd: string,
  fileName: string,
  allowNegation: boolean
): Promise<IgnoreRule[]> {
  const content = await readFileIfExists(fs, path.join(cwd, fileName));
  if (content === null) {
    return [];
  }
  return parseIgnoreLines(new TextDecoder("utf-8", { ignoreBOM: true }).decode(content).split("\n"), allowNegation, "");
}

async function readGitignoreRules(
  fs: FuseFileSystem,
  cwd: string,
  files: Array<Omit<FileEntry, "content">>
): Promise<IgnoreRule[]> {
  const rules: IgnoreRule[] = [];
  for (const file of files) {
    if (path.basename(file.path) !== ".gitignore") {
      continue;
    }

    const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, file.absolutePath));
    const containingDirectory = normalizeRelativePath(path.dirname(file.path));
    rules.push(
      ...parseIgnoreLines(
        content.split("\n"),
        true,
        containingDirectory === "." ? "" : containingDirectory
      )
    );
  }

  return rules;
}

function parseIgnoreLines(lines: string[], allowNegation: boolean, basePath = ""): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of lines) {
    let line = rawLine.trimEnd();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }

    const escapedMarker = line.startsWith("\\#") || line.startsWith("\\!");
    if (escapedMarker) {
      line = line.slice(1);
    }

    const negate = !escapedMarker && allowNegation && line.startsWith("!");
    const patternWithMarker = negate ? line.slice(1) : line;
    if (patternWithMarker.length === 0) {
      continue;
    }

    const anchored = patternWithMarker.startsWith("/");
    const directoryOnly = patternWithMarker.endsWith("/");
    const pattern = stripSlashes(
      directoryOnly ? patternWithMarker.slice(0, -1) : patternWithMarker
    );
    if (pattern.length > 0) {
      rules.push({ pattern, negate, directoryOnly, anchored, basePath });
    }
  }
  return rules;
}

function isIgnoredByGit(relativePath: string, rules: IgnoreRule[]): boolean {
  if (isPathIgnoredByGitRules(relativePath, rules, "path")) {
    return true;
  }

  for (const parent of parentDirectories(relativePath)) {
    if (isPathIgnoredByGitRules(parent, rules, "directory")) {
      return true;
    }
  }

  return false;
}

function isPathIgnoredByGitRules(
  relativePath: string,
  rules: IgnoreRule[],
  targetKind: "path" | "directory"
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (matchesGitRule(relativePath, rule, targetKind)) {
      ignored = !rule.negate;
    }
  }
  return ignored;
}

function parentDirectories(relativePath: string): string[] {
  const segments = normalizeRelativePath(relativePath).split("/");
  const parents: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    parents.push(segments.slice(0, index).join("/"));
  }
  return parents;
}

function isIgnoredAdditively(relativePath: string, rules: IgnoreRule[]): boolean {
  return rules.some((rule) => matchesRule(relativePath, rule));
}

function matchesGitRule(
  relativePath: string,
  rule: IgnoreRule,
  targetKind: "path" | "directory"
): boolean {
  if (!rule.directoryOnly) {
    return matchesRule(relativePath, rule);
  }

  const normalizedPath = normalizeRelativePath(relativePath);
  const scopedPath = pathWithinRuleScope(normalizedPath, rule.basePath);
  if (scopedPath === null) {
    return false;
  }

  if (targetKind === "directory") {
    return pathMatchesDirectorySelf(scopedPath, normalizeRelativePath(rule.pattern), rule.anchored);
  }

  return !rule.negate && matchesRule(relativePath, rule);
}

function matchesRule(relativePath: string, rule: IgnoreRule): boolean {
  const normalizedPath = normalizeRelativePath(relativePath);
  const scopedPath = pathWithinRuleScope(normalizedPath, rule.basePath);
  if (scopedPath === null) {
    return false;
  }
  const normalizedPattern = normalizeRelativePath(rule.pattern);
  if (rule.directoryOnly) {
    return pathMatchesDirectory(scopedPath, normalizedPattern, rule.anchored);
  }

  if (rule.anchored || normalizedPattern.includes("/")) {
    return matchPathSegments(scopedPath.split("/"), normalizedPattern.split("/"));
  }

  return scopedPath.split("/").some((segment) => matchSegment(segment, normalizedPattern));
}

function pathWithinRuleScope(relativePath: string, basePath: string): string | null {
  if (basePath.length === 0) {
    return relativePath;
  }

  if (relativePath === basePath) {
    return "";
  }

  const prefix = `${basePath}/`;
  return relativePath.startsWith(prefix) ? relativePath.slice(prefix.length) : null;
}

function pathMatchesDirectory(relativePath: string, pattern: string, anchored: boolean): boolean {
  if (anchored || pattern.includes("/")) {
    return relativePath === pattern || relativePath.startsWith(`${pattern}/`);
  }

  const segments = relativePath.split("/");
  return segments.some((segment, index) => {
    return matchSegment(segment, pattern) && index < segments.length - 1;
  });
}

function pathMatchesDirectorySelf(
  relativePath: string,
  pattern: string,
  anchored: boolean
): boolean {
  if (anchored || pattern.includes("/")) {
    return relativePath === pattern;
  }

  return relativePath.split("/").some((segment) => matchSegment(segment, pattern));
}

function matchPathSegments(pathSegments: string[], patternSegments: string[]): boolean {
  return matchPathFrom(0, 0);

  function matchPathFrom(pathIndex: number, patternIndex: number): boolean {
    if (patternIndex === patternSegments.length) {
      return pathIndex === pathSegments.length;
    }

    const patternSegment = patternSegments[patternIndex] ?? "";
    if (patternSegment === "**") {
      for (let nextPathIndex = pathIndex; nextPathIndex <= pathSegments.length; nextPathIndex += 1) {
        if (matchPathFrom(nextPathIndex, patternIndex + 1)) {
          return true;
        }
      }
      return false;
    }

    return (
      pathIndex < pathSegments.length &&
      matchSegment(pathSegments[pathIndex] ?? "", patternSegment) &&
      matchPathFrom(pathIndex + 1, patternIndex + 1)
    );
  }
}

function matchSegment(value: string, pattern: string): boolean {
  const patternParts = pattern.split("*");
  if (patternParts.length === 1) {
    return value === pattern;
  }

  let offset = 0;
  for (const [index, part] of patternParts.entries()) {
    if (part.length === 0) {
      continue;
    }

    const foundAt = value.indexOf(part, offset);
    if (foundAt === -1) {
      return false;
    }

    if (index === 0 && foundAt !== 0) {
      return false;
    }

    offset = foundAt + part.length;
  }

  const lastPart = patternParts.at(-1) ?? "";
  return lastPart.length === 0 || value.endsWith(lastPart);
}

async function isDownloadConflict(
  fs: FuseFileSystem,
  localPath: string,
  relativePath: string,
  remoteContent: Uint8Array,
  state: Map<string, UploadedFileState>
): Promise<boolean> {
  const localContent = await readFileIfExists(fs, localPath);
  if (localContent === null) {
    return false;
  }

  const localHash = hashUint8Array(localContent);
  const remoteHash = hashUint8Array(remoteContent);
  const uploadedHash = state.get(relativePath)?.hash;
  const localChanged = uploadedHash === undefined || localHash !== uploadedHash;
  return localChanged && localHash !== remoteHash;
}

async function readFileIfExists(
  fs: FuseFileSystem,
  filePath: string
): Promise<Uint8Array | null> {
  try {
    return await readFuseFile(fs, filePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

async function writeFileAtomically(
  fs: FuseFileSystem,
  workspacePath: string,
  destinationPath: string,
  data: Uint8Array,
  temporarySuffix: string
): Promise<void> {
  const temporaryPath = `${destinationPath}.${crypto.randomUUID()}${temporarySuffix}`;
  await mkdirFusePath(fs, path.dirname(destinationPath), { recursive: true });
  await assertSafeLocalDownloadPath(fs, workspacePath, temporaryPath);
  const parent = await resolveFuseParent(fs, temporaryPath);
  let failed = false;
  try {
    const staged = new BytePath(parent.name);
    const file = await openFuseFile(fs, staged, { root: parent.ino, flag: "wx", mode: 0o600, writeOperation: "write", ownCleanup: (await fs.getattr(parent.ino)).treeCleanup === true });
    try {
      for (let offset = 0; offset < data.length;) {
        const chunk = data.subarray(offset, offset + 65536);
        const count = await fs.write!(file.ino, file.fh, BigInt(offset), chunk);
        if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new Error("Invalid workspace write count.");
        offset += count;
      }
      await fs.flush?.(file.ino, file.fh);
      await file.release();
      await renameFusePath(fs, staged, new BytePath(new TextEncoder().encode(path.basename(destinationPath))), { root: parent.ino });
    } catch (error) {
      failed = true;
      await file.cleanup?.remove().catch(() => undefined);
      throw error;
    } finally {
      await Promise.allSettled([file.cleanup?.close(), file.release()]).then(results => {
        if (!failed) {
          const failure = results.find(result => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
        }
      });
    }
  } catch (error) { failed = true; throw error; }
  finally { await parent.forget().catch(error => { if (!failed) throw error; }); }
}

async function statIfExists(
  fs: FuseFileSystem,
  targetPath: string
): Promise<FuseStat | null> {
  try {
    return await statFusePath(fs, targetPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

async function assertSafeLocalDownloadPath(
  fs: FuseFileSystem,
  workspacePath: string,
  targetPath: string
): Promise<void> {
  const resolvedWorkspacePath = path.resolve(workspacePath);
  const resolvedTargetPath = path.resolve(targetPath);
  const relativePath = path.relative(resolvedWorkspacePath, resolvedTargetPath);

  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error("Workspace download must remain inside the local workspace.");
  }

  let currentPath = resolvedTargetPath;

  while (true) {
    try {
      const stats = await statFusePath(fs, currentPath, { followFinal: false });

      if (stats.type === "symlink") {
        throw new Error("Workspace download must remain inside the local workspace.");
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }

    if (currentPath === resolvedWorkspacePath) {
      return;
    }

    currentPath = path.dirname(currentPath);
  }
}

function createTar(entries: FileEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    chunks.push(createTarHeader(entry.path, entry.bytes));
    chunks.push(entry.content);
    chunks.push(new Uint8Array(paddingFor(entry.bytes)));
  }
  chunks.push(new Uint8Array(1024));
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

function createTarHeader(name: string, size: number): Uint8Array {
  const header = new Uint8Array(512);
  const { entryName, prefix } = splitTarPath(name);
  writeString(header, entryName, 0, 100);
  writeOctal(header, 0o644, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeOctal(header, size, 124, 12);
  writeOctal(header, 0, 136, 12);
  header.fill(32, 148, 156);
  writeString(header, "0", 156, 1);
  writeString(header, "ustar", 257, 5);
  writeString(header, "00", 263, 2);
  writeString(header, prefix, 345, 155);
  writeOctal(header, checksum(header), 148, 8);
  return header;
}

function splitTarPath(name: string): { entryName: string; prefix: string } {
  if (new TextEncoder().encode(name).length <= 100) {
    return { entryName: name, prefix: "" };
  }

  let separatorIndex = name.lastIndexOf("/");
  while (separatorIndex !== -1) {
    const prefix = name.slice(0, separatorIndex);
    const entryName = name.slice(separatorIndex + 1);
    if (new TextEncoder().encode(entryName).length <= 100 && new TextEncoder().encode(prefix).length <= 155) {
      return { entryName, prefix };
    }

    separatorIndex = name.lastIndexOf("/", separatorIndex - 1);
  }

  throw new Error(`Workspace tar path is too long to represent: ${name}`);
}

function writeString(buffer: Uint8Array, value: string, offset: number, length: number): void {
  const text = new TextEncoder().encode(value);
  buffer.set(text.subarray(0, length), offset);
}

function writeOctal(buffer: Uint8Array, value: number, offset: number, length: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  writeString(buffer, text, offset, length - 1);
  buffer[offset + length - 1] = 0;
}

function checksum(buffer: Uint8Array): number {
  return buffer.reduce((sum, value) => sum + value, 0);
}

function paddingFor(size: number): number {
  const remainder = size % 512;
  return remainder === 0 ? 0 : 512 - remainder;
}

function hashUint8Array(buffer: Uint8Array): string {
  return bytesToHex(sha256(buffer));
}

function toRelativePath(root: string, absolutePath: string): string {
  return normalizeRelativePath(path.relative(root, absolutePath));
}

function normalizeRelativePath(value: string): string {
  return stripSlashes(value.split(path.sep).join("/"));
}

function stripSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (value[start] === "/") {
    start += 1;
  }
  while (value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(start, end);
}

function isNotFoundError(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}

function hasOwnErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    Object.prototype.hasOwnProperty.call(error, "code") &&
    (error as { code?: unknown }).code === code
  );
}
