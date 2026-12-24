import { encode } from './hex.js';
import { GitMemory, jsonBytes, utf8Bytes } from './memory.js';
import { rmdirFusePath, symlinkFusePath, setattrFusePath } from "safe-bash-contracts/filesystem";
import { statFusePath, iterateFuseDirectory, readlinkFusePath, removeFusePath, mkdirFusePath, writeFuseFile } from "safe-bash-contracts/filesystem";
import { commandRuntimeIdentity, readBytes, writeBytes, type CommandDefinition, type VirtualShellPlugin } from 'safe-bash-contracts';
import type { FuseFileSystem } from 'safe-bash-contracts';
import { gitModule } from '#git-wasm';
import { isCleanDiff } from './clean-diff.js';

export interface GitLimits { readonly maxEntries: number; readonly maxBytes: number; readonly maxDepth: number; readonly maxHttpRequests: number; readonly maxHttpBytes: number }
export interface GitHttpRequest { readonly url: string; readonly method: string; readonly headers: Readonly<Record<string,string>>; readonly body: Uint8Array; readonly signal: AbortSignal }
export interface GitHttpResponse { readonly status: number; readonly headers: Readonly<Record<string,string>>; readonly body: Uint8Array }
export interface GitCommandsOptions { readonly http?: (request:GitHttpRequest)=>Promise<GitHttpResponse>; readonly limits?: Partial<GitLimits>; readonly replace?: boolean; readonly wasmModule?: object }
interface Entry { path: string; kind: string; mode: number; data: string }
interface Result { needsStdin?: boolean; exitCode: number; stdout: string; stdoutBytes?: string | null; stderr: string; entries: Entry[] | null; request?: {url:string;method:string;headers:Record<string,string>;body:string} | null }
interface GitExports { memory: { readonly buffer: ArrayBufferLike }; git_alloc(length:number):number; git_free(ptr:number,length:number):void; git_execute(ptr:number,length:number):number; git_output_len():number; git_clear_output?():void }
// U+FEFF is part of filesystem names and symlink targets, not an encoding header.
const encoder=new TextEncoder(), decoder=new TextDecoder("utf-8", { ignoreBOM: true });
function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;
  if (code >= 65 && code <= 70) return code - 55;
  return 0;
}
function decode(hex: string, check?: () => void): Uint8Array {
  check?.();
  const out = new Uint8Array(hex.length >>> 1);
  for (let i = 0; i < out.byteLength; i++) {
    if (i % 8192 === 0) check?.();
    out[i] = (hexNibble(hex.charCodeAt(i * 2)) << 4) | hexNibble(hex.charCodeAt(i * 2 + 1));
  }
  return out;
}

interface GitCommandMeta { readonly limits: GitLimits; readonly hasHttp: boolean; readonly wasmModule?: object | undefined }
const gitCommandMeta = new WeakMap<CommandDefinition["execute"], GitCommandMeta>();
let cachedDefaultGitInstance: ReturnType<typeof createGitInstance> | undefined;
let defaultGitExportsBusy = false;
let defaultGitExportsIdleTimer: ReturnType<typeof setTimeout> | undefined;
let defaultGitExportsMicrotaskGeneration = 0;
const MAX_REUSABLE_GIT_WASM_MEMORY_BYTES = 24 * 1024 * 1024;

function createGitInstance(module = gitModule(), check?: () => void, owner?: GitMemory) {
  const budget = { check };
  const memory = new GitMemory(owner, () => budget.check?.());
  const allocations = new Map<number, Array<() => void>>();
  const wasm = (globalThis as unknown as { WebAssembly: {
    Module: { new (bytes: Uint8Array): object; customSections(module: object, name: string): ArrayBuffer[] };
    Instance: new (module: object, imports: object) => { exports: GitExports & { memory: WebAssembly.Memory } };
  } }).WebAssembly;
  try {
    if (owner && module instanceof wasm.Module) {
      const section = wasm.Module.customSections(module, 'git.memory')[0];
      const initial = section && Number(decoder.decode(section));
      if (!initial || !Number.isSafeInteger(initial) || initial < 0) throw new Error('Git engine lacks memory admission metadata');
      memory.reserve(initial);
    }
    const { exports } = new wasm.Instance(module, { git_host: {
      check_budget() {
        try { budget.check?.(); return 1; }
        catch { return 0; }
      },
      reserve_memory(bytes: number) {
        bytes >>>= 0; // WASM i32 parameters carry unsigned allocation sizes.
        if (!owner) return;
        const release = memory.reserve(bytes);
        const pending = allocations.get(bytes);
        if (pending) pending.push(release);
        else allocations.set(bytes, [release]);
      },
      release_memory(bytes: number) {
        bytes >>>= 0;
        const pending = allocations.get(bytes);
        pending?.pop()?.();
        if (pending?.length === 0) allocations.delete(bytes);
      },
      grow_memory(pages: number) {
        // Linear pages cannot shrink. Keep their reservation until disposal,
        // separately from live Rust buffers that retire throughout execution.
        const release = memory.reserve(pages * 65536);
        try { return exports.memory.grow(pages); }
        catch (error) { release(); throw error; }
      },
    } });
    return { exports, budget, release(_failed = false) {
      budget.check = undefined;
      allocations.clear();
      memory.close();
    } };
  } catch (error) { memory.close(); throw error; }
}

function scheduleGitExportsIdleEviction(_microtask = false): void {
  if (defaultGitExportsIdleTimer !== undefined) {
    clearTimeout(defaultGitExportsIdleTimer);
    defaultGitExportsIdleTimer = undefined;
  }
  const gen = ++defaultGitExportsMicrotaskGeneration;
  queueMicrotask(() => {
    if (defaultGitExportsMicrotaskGeneration === gen && !defaultGitExportsBusy) {
      cachedDefaultGitInstance = undefined;
      readOnlyGitResultCache.clear();
    }
  });
}

function acquireDefaultGitExports(check?: () => void, syncMode = false): { exports: GitExports; budget: { check: (() => void) | undefined }; release(failed?: boolean): void } {
  if (defaultGitExportsIdleTimer !== undefined) {
    clearTimeout(defaultGitExportsIdleTimer);
    defaultGitExportsIdleTimer = undefined;
  }
  defaultGitExportsMicrotaskGeneration++;
  if (!defaultGitExportsBusy) {
    defaultGitExportsBusy = true;
    const instance = cachedDefaultGitInstance ?? (cachedDefaultGitInstance = createGitInstance());
    instance.budget.check = check;
    const { exports } = instance;
    return {
      exports,
      budget: instance.budget,
      release(failed = false) {
        instance.budget.check = undefined;
        if (failed || exports.memory.buffer.byteLength > MAX_REUSABLE_GIT_WASM_MEMORY_BYTES) {
          if (cachedDefaultGitInstance === instance) {
            cachedDefaultGitInstance = undefined;
          }
        } else {
          scheduleGitExportsIdleEviction(syncMode);
        }
        defaultGitExportsBusy = false;
      },
    };
  }
  const instance = createGitInstance(gitModule(), check);
  return {
    ...instance,
    release() { instance.budget.check = undefined; },
  };
}

function isQuietGitInit(args: readonly string[]): boolean {
  let sub: string | undefined;
  let quiet = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!sub) {
      if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree") { i++; continue; }
      if (a.startsWith("-")) continue;
      sub = a;
      if (sub !== "init") return false;
      continue;
    }
    if (a === "-q" || a === "--quiet") quiet = true;
  }
  return sub === "init" && quiet;
}

// Hooks and virtual editor scripts can read outside the repository, including
// through nested Git commands. These operations need the complete admitted VFS.
const UNSCOPED_COMMANDS = new Set([
  "clone", "init", "submodule", "worktree", "remote", "fetch", "pull", "push", "bundle", "archive", "daemon", "verify-commit", "verify-tag",
  "commit", "checkout", "switch", "merge", "rebase", "cherry-pick", "revert", "am", "stash"
]);

function normalizeScopedPath(baseCwd: string, rawPath: string): string | undefined {
  const combined = rawPath.startsWith("/") ? rawPath : `${baseCwd === "/" ? "" : baseCwd}/${rawPath}`;
  const parts = combined.split("/");
  const stack: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p || p === ".") continue;
    if (p === "..") return undefined;
    stack.push(p);
  }
  return stack.length > 0 ? "/" + stack.join("/") : undefined;
}

function resolveGitInitTarget(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (env && (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR || env.GIT_OBJECT_DIRECTORY || env.GIT_INDEX_FILE || env.GIT_CONFIG_GLOBAL || env.GIT_CONFIG_SYSTEM)) {
    return undefined;
  }
  if (!cwd.startsWith("/") || args.length === 0) return undefined;
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "-c") {
      i += 2;
      continue;
    }
    break;
  }
  if (args[i] !== "init") return undefined;
  i++;
  let dirArg: string | undefined;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--bare" || a === "--template" || a === "--separate-git-dir" || a.startsWith("--template=") || a.startsWith("--separate-git-dir=")) {
      return undefined;
    }
    if (a === "-b" || a === "--initial-branch" || a === "--shared" || a === "--object-format" || a === "--ref-format") {
      i++;
      if (i >= args.length) return undefined;
      continue;
    }
    if (a === "-q" || a === "--quiet" || a.startsWith("--initial-branch=") || a.startsWith("--shared=") || a.startsWith("--object-format=") || a.startsWith("--ref-format=")) {
      continue;
    }
    if (a.startsWith("-")) return undefined;
    if (dirArg !== undefined) return undefined;
    dirArg = a;
  }
  return normalizeScopedPath(cwd, dirArg ?? ".");
}

const GIT_DIR_ONLY_SUBCOMMANDS = new Set([
  "init", "branch", "tag", "log", "shortlog", "show-ref", "for-each-ref",
  "symbolic-ref", "update-ref", "rev-list", "remote", "notes", "var"
]);

function canScopeGitToGitDirOnly(args: readonly string[], env?: Readonly<Record<string, string | undefined>>): boolean {
  if (env && (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR || env.GIT_OBJECT_DIRECTORY || env.GIT_INDEX_FILE || env.GIT_CONFIG_GLOBAL || env.GIT_CONFIG_SYSTEM)) {
    return false;
  }
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "-c") { i += 2; continue; }
    if (a === "--no-pager" || a === "-p" || a === "--paginate") { i++; continue; }
    if (a.startsWith("-")) return false;
    if (a === "config") {
      return !args.slice(i + 1).some(x => x === "-f" || x === "--file" || x.startsWith("--file=") || x === "--blob");
    }
    return GIT_DIR_ONLY_SUBCOMMANDS.has(a);
  }
  return false;
}

// Only tag creation can need a signing key. Preserve Git's option ordering and
// let the engine parse configuration instead of duplicating its config grammar.
function tagSigningOptions(args: readonly string[]): { prefix: string[]; enabled: boolean | undefined; key: string | undefined } | undefined {
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-c") { i++; continue; }
    if (arg === "--no-pager" || arg === "-p" || arg === "--paginate") continue;
    break;
  }
  if (args[i] !== "tag" || i + 1 === args.length) return undefined;
  const prefix = args.slice(0, i);
  let enabled: boolean | undefined;
  let key: string | undefined;
  for (i++; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg === "-m" || arg === "--message") { i++; continue; }
    if (["-l", "--list", "-n", "-n1", "--contains", "--points-at", "-d", "--delete", "-v", "--verify"].includes(arg)
      || arg.startsWith("--contains=") || arg.startsWith("--points-at=")) return undefined;
    if (arg === "--no-sign") enabled = false;
    else if (arg === "-s" || arg === "--sign") enabled = true;
    else if (arg === "-u" || arg === "--local-user") { enabled = true; key = args[++i]; }
    else if (arg.startsWith("--local-user=") || arg.startsWith("-u")) {
      enabled = true;
      key = arg.startsWith("--local-user=") ? arg.slice(13) : arg.slice(2);
    }
  }
  return enabled === false ? undefined : { prefix, enabled, key };
}

async function includeSigningKey(fs: FuseFileSystem, entries: Entry[], root: string, key: string, signal: AbortSignal, check: () => void, memory: GitMemory): Promise<void> {
  key = key.trim();
  if (key.includes("-----BEGIN ")) return; // Inline key material is already in the invocation/config.
  const paths = key.startsWith("/") ? [key]
    : key.startsWith("~/") ? [`/home/user/${key.slice(2)}`, `/root/${key.slice(2)}`, `${root}/${key.slice(2)}`]
    : key ? [`${root}/${key}`, `/${key}`] : [];
  paths.push(`${root}/.ssh/id_ed25519`, "/home/user/.ssh/id_ed25519", "/root/.ssh/id_ed25519");
  const seen = new Set(entries.map(entry => { check(); return entry.path; }));
  for (const candidate of paths) {
    check();
    const parts: string[] = [];
    for (const part of candidate.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    const path = `/${parts.join("/")}`;
    if (seen.has(path)) continue;
    let data: string;
    let mode: number;
    try {
      check();
      const stat = await statFusePath(fs, path, { signal });
      if (stat.type !== "file") continue;
      mode = stat.mode ?? 0o600;
      check();
      data = await memory.readHex(fs, path, signal);
    } catch (error) {
      check();
      if ((error as { code?: string }).code === "ENOENT") continue;
      throw error;
    }
    for (const dir of ancestorDirs(path.slice(0, path.lastIndexOf("/")) || "/")) {
      if (!seen.has(dir)) {
        memory.reserve(128 + dir.length * 2);
        seen.add(dir);
        entries.push({ path: dir, kind: "directory", mode: 0o755, data: "" });
      }
    }
    memory.reserve(128 + path.length * 2);
    seen.add(path);
    entries.push({ path, kind: "file", mode, data });
  }
}

function canScopeGitToRepoRoot(args: readonly string[], env?: Readonly<Record<string, string | undefined>>): boolean {
  if (env && (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR || env.GIT_OBJECT_DIRECTORY || env.GIT_INDEX_FILE || env.GIT_CONFIG_GLOBAL || env.GIT_CONFIG_SYSTEM)) {
    return false;
  }
  if (args.length === 0) return false;
  if (tagSigningOptions(args)) return true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (UNSCOPED_COMMANDS.has(a)) return false;
    if (a === "--global" || a === "--system" || a === "--bare" || a === "-C" || a === "--git-dir" || a === "--work-tree" || a === "-S" || a === "--gpg-sign" || a.startsWith("-S") || a.startsWith("--gpg-sign=")) return false;
    if (a.startsWith("--git-dir=") || a.startsWith("--work-tree=") || a.startsWith("-C")) return false;
    if (a.includes("..") || a.startsWith("/")) return false;
  }
  return true;
}

function ancestorDirs(targetPath: string): string[] {
  const parts = targetPath.split("/").filter(Boolean);
  const dirs: string[] = [];
  let cur = "";
  for (let i = 0; i < parts.length; i++) {
    cur += "/" + parts[i]!;
    dirs.push(cur);
  }
  return dirs;
}

async function resolveAsyncScopedRepoRoot(
  fs: FuseFileSystem,
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal,
  check: () => void,
): Promise<string | undefined> {
  const initTarget = resolveGitInitTarget(cwd, args, env);
  if (initTarget) {
    try {
      check();
      const st = await statFusePath(fs, initTarget, {...({ signal }), followFinal: false});
      if (st.type === "directory") return initTarget;
    } catch {
      check();
      return undefined;
    }
    return undefined;
  }
  if (!canScopeGitToRepoRoot(args, env) || !cwd.startsWith("/") || cwd === "/") return undefined;
  let cur = cwd;
  while (cur && cur !== "/") {
    try {
      check();
      const gitStat = await statFusePath(fs, `${cur}/.git`, {...({ signal }), followFinal: false});
      if (gitStat.type === "directory") {
        let hasExternal = false;
        check();
        try { await statFusePath(fs, `${cur}/.git/commondir`, {...({ signal }), followFinal: false}); hasExternal = true; } catch { check(); /* Unavailable optional markers do not enable external storage. */ }
        if (!hasExternal) {
          check();
          try { await statFusePath(fs, `${cur}/.git/objects/info/alternates`, {...({ signal }), followFinal: false}); hasExternal = true; } catch { check(); /* Unavailable optional markers do not enable external storage. */ }
        }
        return hasExternal ? undefined : cur;
      }
      return undefined;
    } catch {
      check();
      const idx = cur.lastIndexOf("/");
      cur = idx > 0 ? cur.slice(0, idx) : "/";
    }
  }
  return undefined;
}

function resolveSyncScopedRepoRoot(
  inspectNode: (path: string, follow: boolean) => SyncGitNodeInfo | undefined,
  cwd: string,
  args: readonly string[],
): string | undefined {
  const initTarget = resolveGitInitTarget(cwd, args);
  if (initTarget) {
    const st = inspectNode(initTarget, false);
    return st && st.type === "directory" ? initTarget : undefined;
  }
  if (!canScopeGitToRepoRoot(args) || !cwd.startsWith("/") || cwd === "/") return undefined;
  let cur = cwd;
  while (cur && cur !== "/") {
    const gitNode = inspectNode(`${cur}/.git`, false);
    if (gitNode) {
      if (gitNode.type === "directory" && !inspectNode(`${cur}/.git/commondir`, false) && !inspectNode(`${cur}/.git/objects/info/alternates`, false)) {
        return cur;
      }
      return undefined;
    }
    const idx = cur.lastIndexOf("/");
    cur = idx > 0 ? cur.slice(0, idx) : "/";
  }
  return undefined;
}

async function snapshot(
  fs: FuseFileSystem,
  limits: GitLimits,
  signal: AbortSignal,
  memory: GitMemory,
  check: () => void,
  cwd = "/",
  args: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<Entry[]> {
  memory.reserve(128);
  const entries: Entry[] = [];
  let total = 0;
  const unbounded = limits.maxEntries === Infinity && limits.maxBytes === Infinity && limits.maxDepth === Infinity;
  check();
  const scopedRoot = unbounded ? await resolveAsyncScopedRepoRoot(fs, cwd, args, env, signal, check) : undefined;
  const gitDirOnly = scopedRoot !== undefined && canScopeGitToGitDirOnly(args, env);
  const seenPaths = new Set<string>();
  if (scopedRoot) {
    for (const dir of ancestorDirs(scopedRoot)) {
      memory.reserve(128 + dir.length * 2);
      seenPaths.add(dir);
      entries.push({ path: dir, kind: "directory", mode: 0o755, data: "" });
    }
    const globalConfigs = ["/.gitconfig", ...(env.HOME && env.HOME.startsWith("/") && env.HOME !== "/" ? [`${env.HOME}/.gitconfig`] : [])];
    for (const cfg of globalConfigs) {
      try {
        check();
        const data = await memory.readHex(fs, cfg, signal);
        for (const dir of ancestorDirs(cfg.slice(0, cfg.lastIndexOf("/")) || "/")) {
          if (!seenPaths.has(dir)) {
            memory.reserve(128 + dir.length * 2);
            seenPaths.add(dir);
            entries.push({ path: dir, kind: "directory", mode: 0o755, data: "" });
          }
        }
        if (!seenPaths.has(cfg)) {
          memory.reserve(128 + cfg.length * 2);
          seenPaths.add(cfg);
          entries.push({ path: cfg, kind: "file", mode: 0o644, data });
        }
      } catch {
        check();
        memory.throwIfRefused();
        // Global configuration is best-effort in the scoped snapshot.
      }
    }
  }
  const startRoot = scopedRoot ?? "/";
  const startDepth = scopedRoot ? scopedRoot.split("/").filter(Boolean).length : 0;
  const pending = [{ path: startRoot, depth: startDepth }];
  while(pending.length) {
    const {path,depth}=pending.pop()!;
    check();
    if(depth>limits.maxDepth) throw new Error('Git filesystem depth limit exceeded');
    for await(const childEntry of iterateFuseDirectory(fs, path,{signal,...(limits.maxEntries===Infinity ? {} : {maxEntries:limits.maxEntries-entries.length})})) {
      memory.reserve(192 + (path.length + childEntry.name.length + 1) * 2);
      const child = {...childEntry, name: decoder.decode(childEntry.name)};
      check();
      if(entries.length>=limits.maxEntries) throw new Error('Git filesystem entry limit exceeded');
      const full=path==='/' ? `/${child.name}` : `${path}/${child.name}`;
      if (gitDirOnly && path === scopedRoot && child.name !== ".git") continue;
      if (
        unbounded &&
        scopedRoot !== undefined &&
        child.type === "directory" &&
        full !== scopedRoot &&
        !full.includes("/.git/") &&
        !full.endsWith("/.git") &&
        cwd !== full &&
        !cwd.startsWith(`${full}/`)
      ) {
        try {
          check();
          const nestedGit = await statFusePath(fs, `${full}/.git`, {...({ signal }), followFinal: false});
          if (nestedGit.type === "directory") {
            memory.reserve(256 + full.length * 4 + 20);
            entries.push({ path: full, kind: "directory", mode: 0o755, data: "" });
            entries.push({ path: `${full}/.git`, kind: "directory", mode: 0o755, data: "" });
            try {
              check();
              const data = await memory.readHex(fs, `${full}/.git/HEAD`, signal);
              entries.push({ path: `${full}/.git/HEAD`, kind: "file", mode: 0o644, data });
            } catch {
              check();
              memory.throwIfRefused();
              // Optional HEAD marker in nested repo.
            }
            continue;
          }
        } catch {
          check();
          memory.throwIfRefused();
          // Not a nested git repository.
        }
      }
      if (unbounded && child.type === "directory") {
        pending.push({ path: full, depth: depth + 1 });
        entries.push({ path: full, kind: "directory", mode: 0o755, data: "" });
        continue;
      }
      if (unbounded && scopedRoot !== undefined && child.type === "file" && full.includes("/.git/") && !full.includes("/.git/hooks/")) {
        check();
        const data = await memory.readHex(fs, full, signal);
        entries.push({ path: full, kind: "file", mode: 0o644, data });
        continue;
      }
      check();
      const stat=await statFusePath(fs, full,{...({signal}), followFinal: false});
      if(stat.type==='character') continue;
      total+=utf8Bytes(full, check);
      if(stat.type==='file' && Number.isFinite(limits.maxBytes) && stat.size>BigInt(limits.maxBytes-total)) throw new Error('Git filesystem byte limit exceeded');
      let data = '';
      if(stat.type==='directory') pending.push({path:full,depth:depth+1});
      else if(stat.type==='symlink') {
        if(!fs.readlink) throw new Error('Git requires readlink for symlinks');
        check();
        const target = await readlinkFusePath(fs, full,{signal});
        const release = memory.reserve(target.length * 5);
        try { data = memory.hex(encoder.encode(target)); } finally { release(); }
      }
      else if(stat.type==='file') { check(); data=await memory.readHex(fs,full,signal,limits.maxBytes-total); }
      else throw new Error('Git does not support device entries');
      total+=data.length / 2;
      if(total>limits.maxBytes) throw new Error('Git filesystem byte limit exceeded');
      entries.push({path:full,kind:stat.type,mode:stat.mode ?? (stat.type === 'directory' ? 0o755 : 0o644),data});
    }
  }
  return entries;
}

function entryUnchanged(before: Entry | undefined, after: Entry): boolean {
  if (!before || before.kind !== after.kind || before.data !== after.data) return false;
  // The Git engine normalizes regular files to 100644 or 100755. That
  // normalization is not a request to rewrite the original permissions.
  return before.kind === 'file'
    ? Boolean(before.mode & 0o111) === Boolean(after.mode & 0o111)
    : (before.mode & 0o777) === (after.mode & 0o777);
}

async function publish(fs:FuseFileSystem, before:Entry[], after:Entry[], signal:AbortSignal, memory:GitMemory, check: () => void):Promise<void> {
  memory.reserve((before.length + after.length) * 128);
  const prior=new Map(before.map(e=>{ check(); return [e.path,e] as const; }));
  const next=new Map(after.map(e=>{ check(); return [e.path,e] as const; }));
  const removed=before.filter(e=>{ check(); return !next.has(e.path) || next.get(e.path)!.kind!==e.kind; }).sort((a,b)=>{ check(); return b.path.length-a.path.length; });
  for(const e of removed) {
    check();
    if(e.kind==='directory') { if(!fs.rmdir) throw new Error('Git requires rmdir'); await rmdirFusePath(fs,e.path,{signal}); }
    else { check(); await removeFusePath(fs, e.path,{signal}); }
  }
  for(const e of after.filter(e=>{ check(); return e.kind==='directory'; }).sort((a,b)=>{ check(); return a.path.length-b.path.length; })) {
    check();
    if(prior.get(e.path)?.kind!=='directory') await mkdirFusePath(fs, e.path,{recursive:true,signal});
  }
  for(const e of after.filter(e=>{ check(); return e.kind!=='directory'; })) {
    check();
    const old=prior.get(e.path);
    if(entryUnchanged(old, e)) continue;
    const release = memory.reserve(e.data.length * (e.kind === 'symlink' ? 2 : 0.5));
    try {
    if(e.kind==='symlink') {
      if(!fs.symlink) throw new Error('Git requires symlink support');
      check();
      if(old?.kind===e.kind) await removeFusePath(fs, e.path,{signal});
      check();
      await symlinkFusePath(fs,decoder.decode(decode(e.data, check)),e.path,{signal});
    } else {
      check();
      await writeFuseFile(fs, e.path,decode(e.data, check),{signal,mode:e.mode & 0o777});
      check();
      if(((old?.mode ?? 0) & 0o777)!==(e.mode & 0o777)) await setattrFusePath(fs,e.path,{mode:e.mode & 0o777},{signal});
    }
    } finally { release(); }
  }
}


export function createGitCommand(options:GitCommandsOptions={}):CommandDefinition {
  const limits:GitLimits={maxEntries:Infinity,maxBytes:Infinity,maxDepth:Infinity,maxHttpRequests:Infinity,maxHttpBytes:Infinity,...options.limits};
  for(const [name,value] of Object.entries(limits)) if(value!==Infinity && (!Number.isSafeInteger(value) || value<1)) throw new Error(`${name} must be a positive safe integer or Infinity`);
  const def: CommandDefinition = {name:'git',runtimeIdentity:commandRuntimeIdentity,description:'Git repositories in the virtual filesystem',async execute(context) {
    let discardedOversizedInstance = false;
    let budgetFailed = false;
    let budgetReason: unknown;
    const check = () => {
      if (budgetFailed) throw budgetReason;
      try { context.signal.throwIfAborted(); context.checkBudget?.(); }
      catch (error) { budgetFailed = true; budgetReason = error; throw error; }
    };
    const memory = new GitMemory(context.memoryBudget, check);
    const resultMemory = new GitMemory(memory, check);
    try {
      check();
      let stdin: string | undefined;
      const env = {...context.env, POE_GIT_TIMESTAMP: String(Math.floor(Date.now()/1000))};
      const isVersionOnly = context.args.length === 1 && (context.args[0] === "--version" || context.args[0] === "-v" || context.args[0] === "version");
      if (context.args[0] === 'diff' && !options.wasmModule &&
          limits.maxEntries === Infinity && limits.maxBytes === Infinity && limits.maxDepth === Infinity) {
        const root = await resolveAsyncScopedRepoRoot(context.fs, context.cwd, context.args, env, context.signal, check);
        if (root && await isCleanDiff(context.fs, root, context.args, context.signal, memory, check)) return { exitCode: 0 };
      }
      const before = isVersionOnly ? [] : await snapshot(context.fs,limits,context.signal,memory,check,context.cwd,context.args,env);
      // Finite budgets already take the complete, admitted snapshot. Only the
      // unbounded scoped path needs these individually selected dependencies.
      const signing = limits.maxEntries === Infinity && limits.maxBytes === Infinity && limits.maxDepth === Infinity
        ? tagSigningOptions(context.args) : undefined;
      const signingRoot = signing ? await resolveAsyncScopedRepoRoot(context.fs, context.cwd, context.args, env, context.signal, check) : undefined;
      let signingPending = signingRoot !== undefined;
      let configQuery: string | undefined = signingPending && signing?.enabled === undefined ? "tag.gpgSign"
        : signingPending && signing?.key === undefined ? "user.signingkey" : undefined;
      check();
      const responses: {status:number;headers:Readonly<Record<string,string>>;body:string}[]=[];
      let httpBytes=0;
      let result:Result | undefined;
      for(;;) {
        check();
        if (signingPending && !configQuery) {
          await includeSigningKey(context.fs, before, signingRoot!, signing!.key ?? "", context.signal, check, memory);
          signingPending = false;
        }
        const args = configQuery ? [...signing!.prefix, "config", "--get", configQuery] : context.args;
        result = undefined;
        resultMemory.close();
        const requestMemory = new GitMemory(memory, check);
        try {
          const request = {cwd:context.cwd,args,env,entries:before,responses,stdin};
          // JSON UTF-16 text and encoded bytes; Rust admits its own input copy.
          requestMemory.reserve(jsonBytes(request, check) * 3);
          check();
          const input=encoder.encode(JSON.stringify(request));
          check();
          const handle = createGitInstance(options.wasmModule ?? gitModule(), check, context.memoryBudget ? memory : undefined);
          handle.budget.check = check;
          const { exports } = handle;
          let ptr: number | undefined;
          let wasmFailed=false;
          let executed=false;
          let inWasm=false;
          try {
            check();
            inWasm=true;
            ptr=exports.git_alloc(input.length);
            inWasm=false;
            new Uint8Array(exports.memory.buffer,ptr,input.length).set(input);
            check();
            inWasm=true;
            const output=exports.git_execute(ptr,input.length);
            inWasm=false;
            executed=true;
            check();
            inWasm=true;
            const length=exports.git_output_len();
            inWasm=false;
            if(length>limits.maxBytes*3+limits.maxEntries*1024+limits.maxHttpBytes*2) throw new Error('Git output byte limit exceeded');
            // Decoded UTF-16, parsed strings/entries, and the engine output view.
            resultMemory.reserve(length * 16 + 128);
            result=JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer,output,length))) as Result;
          } catch (err) {
            wasmFailed=true;
            throw err;
          } finally {
            try {
              // A trap leaves Rust stacks/locks interrupted. Drop the instance
              // instead of re-entering it, even to free its request buffer.
              handle.budget.check = undefined;
              if (ptr !== undefined && !inWasm) {
                exports.git_free(ptr,input.length);
                if (executed) exports.git_clear_output?.();
              }
            } finally {
              discardedOversizedInstance ||= !options.wasmModule && exports.memory.buffer.byteLength > MAX_REUSABLE_GIT_WASM_MEMORY_BYTES;
              handle.release(wasmFailed);
            }
          }
        } finally { requestMemory.close(); }
        check();
        if (configQuery) {
          if (result.exitCode !== 0 && result.exitCode !== 1) break;
          const value = result.exitCode === 0 ? result.stdout.trim() : "";
          if (configQuery === "tag.gpgSign") {
            signing!.enabled = ["true", "1", "yes"].includes(value.toLowerCase());
            signingPending = signing!.enabled;
            configQuery = signingPending && signing!.key === undefined ? "user.signingkey" : undefined;
          } else {
            memory.reserve(value.length * 2);
            signing!.key = value;
            configQuery = undefined;
          }
          continue;
        }
        if(result.needsStdin) {
          if(stdin!==undefined) throw new Error('Git requested stdin more than once');
          const scratch = new GitMemory(memory, check);
          try {
          const chunks:Uint8Array[]=[];
          let size=0;
          for await(const chunk of readBytes(context.stdin,context.signal)) {
            check();
            size+=chunk.length;
            if(size>limits.maxBytes) throw new Error('Git stdin byte limit exceeded');
            scratch.reserve(chunk.byteLength + 32);
            chunks.push(chunk);
          }
          scratch.reserve(size);
          const bytes=new Uint8Array(size);
          let offset=0;
          for(const chunk of chunks) { check(); bytes.set(chunk,offset); offset+=chunk.length; }
          stdin=memory.hex(bytes);
          } finally { scratch.close(); }
          continue;
        }
        if(!result.request) break;
        if(!options.http) throw new Error('Git network transport is not configured');
        if(responses.length>=limits.maxHttpRequests) throw new Error('Git HTTP request limit exceeded');
        const request=result.request;
        const httpMemory = new GitMemory(memory, check);
        try {
        httpMemory.reserve(request.body.length / 2);
        const body=decode(request.body, check);
        httpBytes+=body.length;
        if(httpBytes>limits.maxHttpBytes) throw new Error('Git HTTP byte limit exceeded');
        check();
        const response=await options.http({...request,body,signal:context.signal});
        check();
        httpBytes+=response.body.length;
        if(httpBytes>limits.maxHttpBytes) throw new Error('Git HTTP byte limit exceeded');
        httpMemory.reserve(response.body.byteLength);
        memory.reserve(128 + jsonBytes(response.headers, check) * 2);
        responses.push({...response,body:memory.hex(response.body)});
        } finally { httpMemory.close(); }
      }
      if(result.entries!==null) {
        let size=0;
        if(result.entries.length>limits.maxEntries) throw new Error('Git output entry limit exceeded');
        for(const e of result.entries) {
          check();
          if(e.kind==='directory' && limits.maxDepth!==Infinity && e.path.split('/').filter(Boolean).length>limits.maxDepth) {
            throw new Error('Git output filesystem depth limit exceeded');
          }
          size+=utf8Bytes(e.path, check)+e.data.length/2;
        }
        if(size>limits.maxBytes) throw new Error('Git output filesystem byte limit exceeded');
        await publish(context.fs,before,result.entries,context.signal,resultMemory,check);
      }
      check();
      const quietInit = result.exitCode === 0 && isQuietGitInit(context.args);
      resultMemory.reserve((result.stdoutBytes?.length ?? result.stdout.length * 3) + result.stderr.length * 3);
      if (!quietInit) await writeBytes(context.stdout,typeof result.stdoutBytes==='string' ? decode(result.stdoutBytes, check) : encoder.encode(result.stdout),context.signal);
      check();
      await writeBytes(context.stderr,encoder.encode(result.stderr),context.signal);
      check();
      return {exitCode:result.exitCode};
    } catch(error) {
      memory.throwIfRefused();
      check();
      const message = error instanceof Error ? error.message : 'Git execution failed';
      const release = memory.reserve((message.length + 8) * 5);
      try { await writeBytes(context.stderr,encoder.encode(`fatal: ${message}\n`),context.signal); }
      finally { release(); }
      return {exitCode:128};
    } finally {
      resultMemory.close();
      memory.close();
      if (!defaultGitExportsBusy) {
        cachedDefaultGitInstance = undefined;
      }
      readOnlyGitResultCache.clear();
      const gc = (globalThis as { gc?: () => void }).gc;
      if (typeof gc === "function") {
        try { gc(); gc(); } catch { /* Optional collection must not change the command result. */ }
      } else if (discardedOversizedInstance) {
        // Request asynchronous collection after the discarded instance leaves scope.
        try { (globalThis as { Bun?: { gc?: (sync: boolean) => void } }).Bun?.gc?.(false); }
        catch { /* Optional collection must not change the command result. */ }
      }
    }
  }};
  gitCommandMeta.set(def.execute, { limits, hasHttp: Boolean(options.http), wasmModule: options.wasmModule });
  return def;
}
export function createGitCommands(options:GitCommandsOptions={}):readonly CommandDefinition[] { return [createGitCommand(options)]; }
export function gitCommands(options:GitCommandsOptions={}):VirtualShellPlugin {
  const command=createGitCommand(options);
  return {name:'git-commands',setup(host){host.commands.register(command,{replace:options.replace ?? false});}};
}

export interface SyncGitNodeInfo {
  readonly type: "file" | "directory" | "symlink";
  readonly mode: number;
  readonly target?: string;
  readonly children?: ReadonlyArray<{ readonly name: string }>;
}

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  "rev-parse",
  "status",
  "branch",
  "log",
  "diff",
  "show",
  "ls-files",
  "ls-tree",
  "cat-file",
  "describe",
  "tag",
  "shortlog",
  "blame",
  "grep",
  "name-rev",
  "for-each-ref",
  "show-ref",
  "check-ignore",
  "check-attr",
  "var",
  "version",
  "help"
]);

const readOnlyGitResultCache = new Map<string, string>();

function isReadOnlyGitArgs(args: readonly string[]): boolean {
  if (args.length === 0) return false;
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "--version" || a === "-v" || a === "--help" || a === "-h") return true;
    if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree") {
      i += 2;
      continue;
    }
    if (a.startsWith("--git-dir=") || a.startsWith("--work-tree=") || a === "--no-pager" || a === "-p" || a === "--paginate" || a === "--bare") {
      i++;
      continue;
    }
    if (a.startsWith("-")) return false;
    if (a === "config") {
      return args.slice(i + 1).some(x => x === "--get" || x === "--get-all" || x === "--list" || x === "-l");
    }
    if (a === "hash-object") {
      return !args.slice(i + 1).includes("-w");
    }
    if (a === "remote") {
      const rest = args.slice(i + 1);
      return rest.length === 0 || rest[0] === "-v" || rest[0] === "--verbose" || rest[0] === "get-url" || rest[0] === "show";
    }
    if (a === "stash" || a === "worktree") {
      const rest = args.slice(i + 1);
      return rest[0] === "list" || (a === "stash" && rest[0] === "show");
    }
    if (a === "branch" || a === "tag") {
      const rest = args.slice(i + 1);
      if (rest.length === 0) return true;
      if (rest[0] === "-l" || rest[0] === "--list" || rest[0] === "--contains" || rest[0] === "--points-at" || rest[0] === "--merged" || rest[0] === "--no-merged") return true;
      if (rest.length === 1 && (rest[0] === "--show-current" || rest[0] === "-a" || rest[0] === "-r" || rest[0] === "-v" || rest[0] === "-vv")) return true;
      return false;
    }
    return READ_ONLY_GIT_SUBCOMMANDS.has(a);
  }
  return false;
}

function entriesUnchanged(before: readonly Entry[], after: readonly Entry[] | null): boolean {
  if (after === null) return true;
  if (before.length !== after.length) return false;
  const byPath = new Map<string, Entry>();
  for (let i = 0; i < before.length; i++) {
    const b = before[i]!;
    byPath.set(b.path, b);
  }
  for (let i = 0; i < after.length; i++) {
    const a = after[i]!;
    const b = byPath.get(a.path);
    if (!entryUnchanged(b, a)) {
      return false;
    }
  }
  return true;
}

export function evalSyncGit(
  stdinBytes: Uint8Array | undefined,
  args: readonly string[],
  cwd: string,
  inspectNode?: (path: string, follow: boolean) => SyncGitNodeInfo | undefined,
  readFile?: (path: string) => Uint8Array | undefined,
  executeFn?: CommandDefinition["execute"],
  writeFileSync?: (path: string, bytes: Uint8Array, mode?: number) => boolean,
  mkdirSync?: (path: string) => boolean,
  rmSync?: (path: string) => boolean,
): string | undefined {
  if (executeFn) {
    const meta = gitCommandMeta.get(executeFn);
    if (meta) {
      if (meta.hasHttp || meta.wasmModule) return undefined;
      const l = meta.limits;
      if (l.maxEntries !== Infinity || l.maxBytes !== Infinity || l.maxDepth !== Infinity || l.maxHttpRequests !== Infinity || l.maxHttpBytes !== Infinity) {
        return undefined;
      }
    }
  }
  // Signing dependencies are loaded by the async bridge without scanning the
  // rest of the virtual filesystem.
  if (tagSigningOptions(args)) return undefined;
  const readOnly = isReadOnlyGitArgs(args);
  if (!readOnly && (!writeFileSync || !mkdirSync || !rmSync)) return undefined;
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v" || args[0] === "version")) {
    return undefined;
  }
  if (!inspectNode || !readFile) return undefined;

  const entries: Entry[] = [];
  let totalBytes = 0;
  const scopedRoot = resolveSyncScopedRepoRoot(inspectNode, cwd, args);
  const seenPaths = new Set<string>();
  if (scopedRoot) {
    for (const dir of ancestorDirs(scopedRoot)) {
      seenPaths.add(dir);
      entries.push({ path: dir, kind: "directory", mode: 0o755, data: "" });
    }
    for (const cfg of ["/.gitconfig", "/root/.gitconfig"]) {
      const fb = readFile(cfg);
      if (fb) {
        const parent = cfg.slice(0, cfg.lastIndexOf("/")) || "/";
        if (parent !== "/" && !seenPaths.has(parent)) {
          seenPaths.add(parent);
          entries.push({ path: parent, kind: "directory", mode: 0o755, data: "" });
        }
        seenPaths.add(cfg);
        entries.push({ path: cfg, kind: "file", mode: 0o644, data: encode(fb) });
      }
    }
  }
  const startRoot = scopedRoot ?? "/";
  const startDepth = scopedRoot ? scopedRoot.split("/").filter(Boolean).length : 0;
  const pending: Array<{ path: string; depth: number }> = [{ path: startRoot, depth: startDepth }];
  while (pending.length > 0) {
    const { path, depth } = pending.pop()!;
    if (depth > 32) return undefined;
    const dirNode = inspectNode(path, false);
    if (!dirNode || dirNode.type !== "directory" || !dirNode.children) return undefined;
    for (let i = 0; i < dirNode.children.length; i++) {
      const child = dirNode.children[i]!;
      if (entries.length >= 4096) return undefined;
      const full = path === "/" ? `/${child.name}` : `${path}/${child.name}`;
      const stat = inspectNode(full, false);
      if (!stat) continue;
      let bytes: Uint8Array;
      if (stat.type === "directory") {
        if (
          scopedRoot !== undefined &&
          full !== scopedRoot &&
          !full.includes("/.git/") &&
          !full.endsWith("/.git") &&
          cwd !== full &&
          !cwd.startsWith(`${full}/`)
        ) {
          const nestedGit = inspectNode(`${full}/.git`, false);
          if (nestedGit && nestedGit.type === "directory") {
            entries.push({ path: full, kind: "directory", mode: 0o755, data: "" });
            entries.push({ path: `${full}/.git`, kind: "directory", mode: 0o755, data: "" });
            const headBytes = readFile(`${full}/.git/HEAD`);
            if (headBytes) {
              entries.push({ path: `${full}/.git/HEAD`, kind: "file", mode: 0o644, data: encode(headBytes) });
            }
            continue;
          }
        }
        bytes = new Uint8Array(0);
        pending.push({ path: full, depth: depth + 1 });
      } else if (stat.type === "symlink") {
        bytes = encoder.encode(stat.target ?? "");
      } else if (stat.type === "file") {
        const fb = readFile(full);
        if (!fb) return undefined;
        bytes = fb;
      } else {
        return undefined;
      }
      totalBytes += full.length + bytes.byteLength;
      if (totalBytes > 512 * 1024) return undefined;
      entries.push({ path: full, kind: stat.type, mode: stat.mode, data: encode(bytes) });
    }
  }

  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const stdinHex = stdinBytes === undefined ? undefined : encode(stdinBytes);
  const inputJson = JSON.stringify({ cwd, args, entries, responses: [], stdin: stdinHex });
  const cached = readOnlyGitResultCache.get(inputJson);
  if (cached !== undefined) return cached;

  try {
    const handle = acquireDefaultGitExports();
    const { exports } = handle;
    const input = encoder.encode(inputJson);
    const ptr = exports.git_alloc(input.length);
    let result: Result;
    let wasmFailed = false;
    try {
      new Uint8Array(exports.memory.buffer, ptr, input.length).set(input);
      const output = exports.git_execute(ptr, input.length);
      const length = exports.git_output_len();
      result = JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, output, length))) as Result;
    } catch (err) {
      wasmFailed = true;
      throw err;
    } finally {
      try {
        if (!wasmFailed) { exports.git_free(ptr, input.length); exports.git_clear_output?.(); }
      } finally {
        handle.release(wasmFailed);
      }
    }
    if (result.needsStdin || result.exitCode !== 0 || result.stderr !== "" || result.request) return undefined;
    let outStr: string;
    if (typeof result.stdoutBytes === "string") {
      const rawBytes = decode(result.stdoutBytes);
      if (rawBytes.includes(0)) return undefined;
      try {
        outStr = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
      } catch {
        return undefined;
      }
    } else {
      outStr = result.stdout;
    }
    if (outStr.includes("\0")) return undefined;
    if (isQuietGitInit(args)) outStr = "";
    if (entriesUnchanged(entries, result.entries)) {
      if (readOnly && inputJson.length <= 65536) {
        if (readOnlyGitResultCache.size >= 16) {
          const oldest = readOnlyGitResultCache.keys().next().value;
          if (oldest !== undefined) readOnlyGitResultCache.delete(oldest);
        }
        readOnlyGitResultCache.set(inputJson, outStr);
      }
      return outStr;
    }
    // These fallible callbacks cannot publish a snapshot atomically. Decline
    // before any effect so the async evaluator can safely execute the command.
    return undefined;
  } catch {
    return undefined;
  }
}
