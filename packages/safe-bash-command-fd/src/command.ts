import { decodeFdPath, encodeFdPath, fdFilesystemPath } from './paths.js';
import { createFdOutput } from './output.js';
import { ownerFilter } from './ownership.js';
import { FdUsageError } from './errors.js';
import { assertCommandRequirements } from 'safe-bash-contracts/command-requirements';
import { FdMemory } from './memory.js';
import { fdTemplate, formatFdPath } from './templates.js';
export { formatFdPath } from './templates.js';
import { commandRuntimeIdentity, getCommandArguments, writeBytes, FsError, type CommandHandler, type CommandContext, type CommandDefinition, type CommandResult } from 'safe-bash-contracts';
import { resolvePath, posixPath, FsError as CoreFsError, type FuseStat } from '@poe-code/safe-fs/core';
import { statFusePath, resolveFusePath, readFuseFileStream, iterateFuseDirectory } from '@poe-code/safe-fs/runtime-core';
const isFsErrorInstance = (error: unknown): error is FsError => error instanceof FsError || error instanceof CoreFsError;
import { parseFdArguments, type FdArguments } from './arguments.js';

export interface FdLimits { readonly maxDepth: number; readonly maxEntries: number }
export interface FdCommandOptions {
  readonly limits?: Partial<FdLimits>;
  readonly execute?: CommandHandler;
  readonly maxDepth?: number;
  readonly maxEntries?: number;
  readonly maxIgnoreFileBytes?: number;
  readonly maxRegexSteps?: number;
  readonly maxRegexBufferBytes?: number;
  readonly replace?: boolean;
}
export interface FdMatcher {
  pattern(source: string, subject: string, mode: FdArguments['mode'], caseMode: FdArguments['caseMode']): Promise<boolean>;
  ignores(contents: string): Promise<readonly {pattern: string; include: boolean}[]>;
  glob(source: string, subject: string, directory: boolean, ancestors: boolean): Promise<boolean>;
}
export type FdMatchingScope = (context: CommandContext, run: (matcher: FdMatcher) => Promise<CommandResult>) => Promise<CommandResult>;
const sharedEncoder = new TextEncoder();
const requirements = [
  {id:'metadata',description:'Inspect search entries',operations: ["getattr"]},
  {id:'directory',description:'Traverse directories and detect symlink loops',operations: ["opendir","readdir","releasedir","lookup","readlink"]},
  {id:'ignore',description:'Read virtual ignore files',operations: ["open","read","release"]},
] as const;
interface Rule { base: string; pattern: string; include: boolean; priority: number }
function rootPrefixNeeded(path: string): boolean { return !path.startsWith('./') && !path.startsWith('../'); }
function sizeFilter(source: string): (size: bigint) => boolean {
  const parsed=/^([+-]?)(\d+)(b|[kmgt]i?b?)$/iu.exec(source);
  if (!parsed) throw new FdUsageError(`invalid size '${source}'`);
  const unit=(parsed[3] ?? 'b').toLowerCase(); const power='bkmgt'.indexOf(unit[0]!);
  const value=BigInt(parsed[2]!) * (unit.includes('i') ? 1024n : 1000n)**BigInt(power);
  return size => parsed[1]==='+' ? size>=value : parsed[1]==='-' ? size<=value : size===value;
}
// humantime 2.1.0 units, in nanoseconds. M is months; m is minutes.
const durationUnits: Readonly<Record<string, bigint>> = {
  nanos: 1n, nsec: 1n, ns: 1n,
  usec: 1000n, us: 1000n,
  millis: 1_000_000n, msec: 1_000_000n, ms: 1_000_000n,
  seconds: 1_000_000_000n, second: 1_000_000_000n, secs: 1_000_000_000n, sec: 1_000_000_000n, s: 1_000_000_000n,
  minutes: 60_000_000_000n, minute: 60_000_000_000n, mins: 60_000_000_000n, min: 60_000_000_000n, m: 60_000_000_000n,
  hours: 3_600_000_000_000n, hour: 3_600_000_000_000n, hrs: 3_600_000_000_000n, hr: 3_600_000_000_000n, h: 3_600_000_000_000n,
  days: 86_400_000_000_000n, day: 86_400_000_000_000n, d: 86_400_000_000_000n,
  weeks: 604_800_000_000_000n, week: 604_800_000_000_000n, w: 604_800_000_000_000n,
  months: 2_630_016_000_000_000n, month: 2_630_016_000_000_000n, M: 2_630_016_000_000_000n,
  years: 31_557_600_000_000_000n, year: 31_557_600_000_000_000n, y: 31_557_600_000_000_000n,
};
function duration(source: string): bigint | undefined {
  let offset = 0, total = 0n, components = 0;
  while (offset < source.length) {
    while (offset < source.length && source[offset]!.trim() === '') offset++;
    if (offset === source.length) break;
    if (source[offset]! < '0' || source[offset]! > '9') return undefined;
    let amount = 0n;
    while (offset < source.length) {
      const char = source[offset]!;
      if (char >= '0' && char <= '9') {
        amount = amount * 10n + BigInt(char);
        if (amount > 18_446_744_073_709_551_615n) return undefined;
      } else if (char.trim() !== '') break;
      offset++;
    }
    const start = offset;
    while (offset < source.length && (source[offset]! >= 'a' && source[offset]! <= 'z' || source[offset]! >= 'A' && source[offset]! <= 'Z')) offset++;
    const unit = source.slice(start, offset);
    if (!Object.hasOwn(durationUnits, unit)) return undefined;
    total += amount * durationUnits[unit]!;
    if (total > 18_446_744_073_709_551_615_999_999_999n) return undefined;
    components++;
  }
  return components ? total : undefined;
}
function timestamp(source: string, now: number): bigint {
  if (source.startsWith('@')) {
    let offset = source[1] === '+' || source[1] === '-' ? 2 : 1;
    if (offset === source.length) throw new FdUsageError(`invalid time '${source}'`);
    for (; offset < source.length; offset++) {
      if (source[offset]! < '0' || source[offset]! > '9') throw new FdUsageError(`invalid time '${source}'`);
    }
    const value = Number(source.slice(1)) * 1000;
    if (!Number.isSafeInteger(value)) throw new FdUsageError(`invalid time '${source}'`);
    return BigInt(value) * 1_000_000n;
  }
  const elapsed = duration(source);
  if (elapsed !== undefined) return BigInt(now) * 1_000_000n - elapsed;
  const fractional = /^(\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2})\.(\d+)(z|[+-]\d{2}:\d{2})$/iu.exec(source);
  const value = Date.parse(fractional ? fractional[1]! + fractional[3]! : source);
  if (!Number.isFinite(value)) throw new FdUsageError(`invalid time '${source}'`);
  // Parse the fraction separately: Date.parse only retains milliseconds.
  return BigInt(value) * 1_000_000n + (fractional ? BigInt(fractional[2]!.slice(0, 9).padEnd(9, '0')) : 0n);
}
export function createFdCommandWithMatcher(scope: FdMatchingScope, options: FdCommandOptions = {}): CommandDefinition {
  const maxEntries=options.limits?.maxEntries ?? options.maxEntries ?? Infinity;
  for (const [name,value] of Object.entries({...options,...options.limits})) if (name.startsWith('max') && value!==undefined && value!==Infinity && (typeof value!=='number' || !Number.isSafeInteger(value) || value<1)) throw new Error(`${name} must be a positive safe integer or Infinity`);
  return { name:'fd', runtimeIdentity:commandRuntimeIdentity, filesystemRequirements:requirements, description:'Find files and directories in the virtual filesystem', async execute(context) {
    const memory = new FdMemory(context.memoryBudget);
    const caller = context;
    let exhausted: { reason: unknown } | undefined;
    const checkBudget = () => {
      if (memory.failure) throw memory.failure.reason;
      if (exhausted) throw exhausted.reason;
      caller.signal.throwIfAborted();
      try { caller.checkBudget?.(); }
      catch (reason) { exhausted = { reason }; throw reason; }
    };
    const checkedContext = { ...context, checkBudget };
    try {
      checkBudget();
      // Parsed arguments and template parts remain live throughout the search.
      memory.reserve(256 + context.args.reduce((bytes, arg) => bytes + 128 + arg.length * 64, 0));
      const carrier=getCommandArguments(context);
      const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
      for (let i=0;i<context.args.length;i++) decoder.decode(carrier.bytes(i)!);
      const args=parseFdArguments(context.args);
      if (args.help || args.version) {
        await writeBytes(context.stdout,new TextEncoder().encode(args.version ? 'fd (safe-bash)\n' : 'Usage: fd [OPTIONS] [PATTERN] [PATH ...]\nPatterns: --regex, -g --glob, -F --fixed-strings\n          -s --case-sensitive, -i --ignore-case, -p --full-path, --and PATTERN\nFilters: -e EXT, -t TYPE, -E GLOB, -d DEPTH, --min-depth N, --exact-depth N, -S SIZE\n         --changed-within/--newer TIME, --changed-before/--older TIME\n         -o USER:GROUP, -1, --max-results N, -q\nTraversal: --one-file-system/--mount/--xdev, --search-path PATH\n           --prune, --ignore-file PATH, --show-errors\nVisibility: -H/--no-hidden, -I/--ignore, --no-ignore-vcs/--ignore-vcs\n            --no-ignore-parent, -u, -L/--no-follow\nOutput: -c/--color WHEN, --hyperlink[=WHEN], --strip-cwd-prefix[=WHEN]\n        -0, -a/--relative-path, -l, --format FORMAT\n        -x COMMAND ... ;, -X COMMAND ... ;\n'),context.signal);
        return {exitCode:0};
      }
      const searchContext=args.baseDirectory===undefined ? checkedContext : {...checkedContext,cwd:resolvePath(context.cwd,args.baseDirectory)};
      return await scope(searchContext, matcher => find(searchContext,args,matcher,maxEntries,options.maxIgnoreFileBytes ?? Infinity, options.limits?.maxDepth ?? options.maxDepth ?? Infinity, memory, options.execute));
    } catch(error) {
      if (memory.failure) throw memory.failure.reason;
      checkBudget();
      await writeBytes(context.stderr,new TextEncoder().encode(`fd: ${error instanceof Error ? error.message : 'internal error'}\n`),context.signal);
      return {exitCode:error instanceof FdUsageError ? 2 : 1};
    } finally { memory.clear(); }
  }};
}
async function find(context: CommandContext & { checkBudget: () => void }, a: FdArguments, matcher: FdMatcher, maximum: number,maxIgnoreFileBytes: number,maxDepth: number,memory: FdMemory,execute?: CommandHandler): Promise<CommandResult> {
  const signal=context.signal, fs=context.fs, io={signal}, checkBudget=context.checkBudget;
  const sizes=a.sizes.map(sizeFilter), now=Date.now(), within=a.within===undefined ? undefined : timestamp(a.within,now), before=a.before===undefined ? undefined : timestamp(a.before,now);
  if (a.color === 'always') memory.reserve(32768 + (context.env.LS_COLORS?.length ?? 0) * 128);
  const outputMemory = new FdMemory(memory), matchMemory = new FdMemory(memory);
  const output=createFdOutput(context,a,outputMemory);
  const commands = a.exec.map(command => command.map(fdTemplate));
  const pathTemplate = fdTemplate('{}');
  const owner=a.owner===undefined ? undefined : await ownerFilter(a.owner,context,memory);
  const matches: string[]=[]; let visited=0, found=0, failed=false, executionFailed=false;
  let emitPending = "";
  const flushEmit = async () => {
    checkBudget();
    if (emitPending.length > 0) {
      const chunk = emitPending;
      emitPending = "";
      const release = memory.reserve(128 + chunk.length * 32);
      try { await writeBytes(context.stdout, encodeFdPath(chunk), signal); }
      finally { release(); outputMemory.clear(); }
    }
  };
  const emit = async (text: string) => {
    checkBudget();
    const release = memory.reserve((emitPending.length + text.length) * 2);
    try { emitPending += text; } finally { release(); }
    if (emitPending.length >= 16384) await flushEmit();
  };
  const report = async (error: unknown, traversal = false) => {
    if (memory.failure) throw memory.failure.reason;
    checkBudget();
    await flushEmit();
    if (traversal && !a.showErrors) return;
    if (!traversal) failed = true;
    await writeBytes(context.stderr, sharedEncoder.encode(`fd: ${error instanceof Error ? error.message : 'filesystem error'}\n`), signal);
  };
  const pending = new Set<Promise<void>>();
  let invocationError: { error: unknown } | undefined;
  const invoke=async (paths: string[]) => {
    const invocationMemory = new FdMemory(memory);
    try {
    for (const template of commands) {
      checkBudget();
      invocationMemory.reserve(128 + template.length * 64);
      const command: string[]=[]; let placeholder=false;
      for (const token of template) {
        const has=token.count>0; placeholder ||= has;
        for (const path of has ? paths : ['']) {
          command.push(formatFdPath(token,path,a.pathSeparator,invocationMemory));
        }
      }
      if (!placeholder) {
        invocationMemory.reserve(64 + paths.length * 16);
        for (const path of paths) command.push(formatFdPath(pathTemplate,path,a.pathSeparator,invocationMemory));
      }
      const argumentValues = getCommandArguments(context).withValues(command.slice(1).map(encodeFdPath));
      const result=context.invoke ? await context.invoke(command[0]!,argumentValues.args,{argumentValues,cwd:context.cwd,stdin:(async function*(){})(),stdinIsDefault:true,signal}) : execute ? await execute({...context,command:command[0]!,args:argumentValues.args,argumentValues,stdin:(async function*(){})()}) : (()=>{throw new Error('command invocation is unavailable');})();
      invocationMemory.clear();
      if (result.exitCode!==0) {
        executionFailed = true;
        if (!a.batch) break;
      }
    }
    } finally { invocationMemory.clear(); }
  };
  const dispatch = async (path: string) => {
    if (invocationError) throw invocationError.error;
    const release = memory.reserve(128 + path.length * 2);
    const task = invoke([path]).catch(error => { invocationError ??= { error }; }).finally(() => { pending.delete(task); release(); });
    pending.add(task);
    if (pending.size >= a.threads) await Promise.race(pending);
    checkBudget();
  };
  const readRules = async (path: string, base: string, priority: number, storage: FdMemory, optional=false): Promise<Rule[]> => {
    checkBudget();
    assertCommandRequirements(context,requirements,['ignore']);
    const scratch = new FdMemory(memory);
    try {
      let decoder = new TextDecoder('utf-8', {fatal:true});
      let text = '', line = '', invalid = false;
      for await (const bytes of readFuseFileStream(fs,fdFilesystemPath(path),{signal,...(Number.isFinite(maxIgnoreFileBytes) ? {maxBytes:maxIgnoreFileBytes} : {})})) {
        checkBudget();
        // Decode/concatenate, split lines and parse rule records only after admission.
        scratch.reserve(128 + bytes.length * 128);
        for (let start = 0; start < bytes.length;) {
          checkBudget();
          const newline = bytes.indexOf(10, start);
          const end = newline === -1 ? bytes.length : newline + 1;
          if (!invalid) {
            try { line += decoder.decode(bytes.subarray(start, end), {stream:true}); }
            catch (error) {
              if (!(error instanceof TypeError)) throw error;
              invalid = true;
              line = '';
              // Only the file's initial BOM is stripped, including after recovery.
              decoder = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true});
            }
          }
          if (newline !== -1) {
            if (!invalid) text += line;
            line = '';
            invalid = false;
          }
          start = end;
        }
      }
      checkBudget();
      if (!invalid) {
        try { text += line + decoder.decode(); }
        catch (error) { if (!(error instanceof TypeError)) throw error; }
      }
      const parsed = await matcher.ignores(text);
      storage.reserve(64 + parsed.reduce((bytes, rule) => bytes + 128 + rule.pattern.length * 2, 0));
      return parsed.map(rule => ({base,priority,...rule}));
    } catch(error) {
      if (memory.failure) throw memory.failure.reason;
      checkBudget();
      if (optional && isFsErrorInstance(error) && (error.code==='ENOENT' || error.code==='EISDIR' || error.code==='ENOTDIR')) return [];
      throw error;
    } finally { scratch.clear(); }
  };
  // Local fd/ignore/git rules outrank repository excludes, then global and
  // explicit files. Later files and deeper directories win within each tier.
  const customRules: Rule[] = [];
  if (a.ignore && a.ignoreGlobal) {
    const config=context.env.XDG_CONFIG_HOME || (context.env.HOME ? posixPath.join(context.env.HOME,'.config') : undefined);
    if (config) for (const rule of await readRules(resolvePath(context.cwd,posixPath.join(config,'fd/ignore')),context.cwd,-2,memory,true)) customRules.push(rule);
  }
  for (const file of a.ignoreFiles)
    for (const rule of await readRules(resolvePath(context.cwd,file),context.cwd,-2,memory)) customRules.push(rule);
  const load=async (dir: string, inherited: Rule[], repository: boolean, storage: FdMemory, present?: ReadonlySet<string>, read=true): Promise<[Rule[], boolean]> => {
    checkBudget();
    if (!a.ignore) return [inherited,repository];
    let root=false;
    if (a.ignoreVcs) {
      if (present) root=present.has('.git');
      else {
        const marker=posixPath.join(dir,'.git');
        assertCommandRequirements(context,requirements,['metadata']);
        try { await statFusePath(fs,fdFilesystemPath(marker),{...io,followFinal:false}); root=true; }
        catch(error) { checkBudget(); if (!(isFsErrorInstance(error) && error.code==='ENOENT')) throw error; }
      }
    }
    repository ||= root;
    if (!read) return [inherited,repository];
    storage.reserve(64 + inherited.length * 16);
    const rules=root ? inherited.filter(rule=>rule.priority!==0 && rule.priority!==-1) : [...inherited];
    if (root) for (const rule of await readRules(posixPath.join(dir,'.git/info/exclude'),dir,-1,storage,true)) rules.push(rule);
    for (const [name,priority] of [['.gitignore',0],['.ignore',1],['.fdignore',2]] as const) {
      if (name==='.gitignore' && (!a.ignoreVcs || (a.requireGit && !repository))) continue;
      if (present && !present.has(name)) continue;
      const path=posixPath.join(dir,name);
      for (const rule of await readRules(path,dir,priority,storage,true)) rules.push(rule);
    }
    return [rules,repository];
  };
  const accepted=async(path: string,name: string,directory: boolean,rules: Rule[],searchRoot: string): Promise<boolean> => {
    for (const pattern of a.excludes) if (await matcher.glob(pattern,path.slice(searchRoot==='/' ? 1 : searchRoot.length+1),directory,true) || await matcher.glob(pattern,name,directory,true)) return false;
    let ignored=false, priority=-Infinity;
    for (const rule of rules) if (rule.priority>=priority && await matcher.glob(rule.pattern,path.slice(rule.base==='/' ? 1 : rule.base.length+1),directory,true)) { ignored=!rule.include; priority=rule.priority; }
    return !ignored;
  };
  const extensions=a.extensions.map(extension=>({length:extension.length+1,suffix:'.'+extension.toLowerCase()}));
  const ordinary=a.types.filter(t=>t!=='empty' && t!=='executable');
  const executableType=a.types.includes('executable'), emptyType=a.types.includes('empty');
  const selected=async(path: string,name: string,type: FuseStat['type'],depth: number,stat?: FuseStat): Promise<boolean> => {
    if (depth<a.minDepth || depth>a.maxDepth) return false;
    if (extensions.length) {
      const lower=name.toLowerCase();
      if (!extensions.some(extension=>name.length>extension.length && lower.endsWith(extension.suffix))) return false;
    }
    for (const pattern of a.patterns) if (pattern && !await matcher.pattern(pattern,a.fullPath ? path : name,a.mode,a.caseMode)) return false;
    const executable=executableType && type==='file';
    if ((ordinary.length || executableType) && !ordinary.includes(type) && !executable) return false;
    if (sizes.length && type!=='file') {
      if (type!=='symlink') return false;
      assertCommandRequirements(context,requirements,['metadata']);
      try {
        // Size eligibility follows the target, but without -L the size below
        // still comes from the link itself and -t l keeps its entry type.
        const target=await statFusePath(fs,fdFilesystemPath(path),io);
        checkBudget();
        if (target.type!=='file') return false;
      } catch(error) {
        checkBudget();
        if (isFsErrorInstance(error) && (error.code==='ENOENT' || error.code==='ENOTDIR' || error.code==='ELOOP')) return false;
        throw error;
      }
    }
    if (emptyType) {
      if (type==='directory') {
        const directory = await resolveFusePath(fs, fdFilesystemPath(path), io);
        try {
          checkBudget();
          const handle = await fs.opendir(directory.ino, io);
          try {
            checkBudget();
            const page = await fs.readdir(directory.ino, handle, 0n, 1, io);
            checkBudget();
            if (page.entries.length) return false;
            if (!page.eof) throw new FsError('EIO', { path, syscall: 'readdir' });
          } finally { await fs.releasedir(directory.ino, handle); }
        } finally { await directory.forget(); }
        checkBudget();
      } else if (type!=='file') return false;
    }
    if (owner || executable || (emptyType && type==='file') || sizes.length || a.within!==undefined || a.before!==undefined) {
      assertCommandRequirements(context,requirements,['metadata']);
      const metadata=stat ?? await statFusePath(fs,fdFilesystemPath(path),{...io,followFinal:false});
      if (owner && !owner(metadata,path)) return false;
      if (executable) {
        if (metadata.mode===undefined) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'executable mode is unavailable'});
        if (!(metadata.mode&0o111)) return false;
      }
      if (emptyType && type==='file' && metadata.size!==0n) return false;
      if (!sizes.every(filter=>filter(metadata.size))) return false;
      if (a.within!==undefined || a.before!==undefined) {
        if (metadata.mtimeNs===undefined) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'modification time is unavailable'});
        if (within!==undefined && metadata.mtimeNs<=within || before!==undefined && metadata.mtimeNs>=before) return false;
      }
    }
    return true;
  };
  const canonicalPath = async (path: string, storage: FdMemory): Promise<string> => {
    checkBudget();
    const entry = await resolveFusePath(fs, fdFilesystemPath(path), io);
    try {
      const bytes = entry.canonicalPath.bytes();
      storage.reserve(128 + bytes.byteLength * 32);
      return decodeFdPath(bytes);
    }
    finally { await entry.forget(); }
  };
  const walk=async(dir: string,label: string,depth: number,rules: Rule[],repository: boolean,ancestors: Set<string>,prefixCwd: boolean,searchRoot: string,rootStat: FuseStat): Promise<boolean> => {
    checkBudget(); if (depth > maxDepth) throw new Error('traversal depth limit exceeded'); if (depth>=a.maxDepth) return false;
    assertCommandRequirements(context,requirements,['metadata','directory']);
    const directoryMemory = new FdMemory(memory);
    let canonical: string | undefined;
    try {
      canonical=await canonicalPath(dir, directoryMemory);
      if (ancestors.has(canonical)) throw new Error(`filesystem loop at '${label}'`);
      ancestors.add(canonical);
      const entries: { name: string; type: FuseStat['type'] }[] = [];
      const present = new Set<string>();
      try {
        for await (const entry of iterateFuseDirectory(fs,fdFilesystemPath(dir),{signal,...(Number.isFinite(maximum) ? {maxEntries:maximum-visited} : {})})) {
          checkBudget();
          // Keep the entire sorted frontier charged while descending into children.
          // Includes decoded names, records, sort scratch and the name set.
          directoryMemory.reserve(192 + entry.name.byteLength * 32);
          const name = decodeFdPath(entry.name);
          entries.push({ name, type: entry.type });
          present.add(name);
          if ((entries.length&1023)===0) { await new Promise<void>(resolve=>setTimeout(resolve,0)); checkBudget(); }
        }
      } catch(error) {
        checkBudget();
        if (isFsErrorInstance(error) && error.code==='EFBIG' && Number.isFinite(maximum)) throw new FsError('EFBIG',{syscall:'readdir',path:dir,cause:error,message:'filesystem entry limit exceeded'});
        throw error;
      }
      checkBudget();
      const [local,inRepo]=await load(dir,rules,repository,directoryMemory,present);
      entries.sort((l,r)=>{ checkBudget(); return l.name<r.name ? -1 : l.name>r.name ? 1 : 0; });
      for (const entry of entries) {
        checkBudget();
        if (++visited>maximum) throw new Error('filesystem entry limit exceeded');
        if ((visited&1023)===0) { await new Promise<void>(resolve=>setTimeout(resolve,0)); checkBudget(); }
        const entryMemory = new FdMemory(memory);
        try {
        entryMemory.reserve(256 + (dir.length + label.length + entry.name.length * 2 + 4) * 32);
        const path=posixPath.join(dir,entry.name), display=label ? label+(label.endsWith('/') ? '' : '/')+entry.name : entry.name;
        try {
        let type=entry.type, stat: FuseStat | undefined;
        if (type==='symlink' && a.follow) {
          assertCommandRequirements(context,requirements,['metadata']);
          try { stat=await statFusePath(fs,fdFilesystemPath(path),io); type=stat.type; } catch(error) { checkBudget(); if (!(isFsErrorInstance(error) && error.code==='ENOENT')) throw error; }
          if (type==='directory' && ancestors.has(await canonicalPath(path,entryMemory))) continue;
        }
        const directory=type==='directory';
        if (!a.hidden && entry.name.startsWith('.')) continue;
        if ((a.excludes.length || local.length) && !await accepted(path,entry.name,directory,local,searchRoot)) continue;
        if (await selected(path,entry.name,type,depth+1,stat)) {
          found++; const rawOut=a.absolute ? path : !a.stripCwdPrefix && prefixCwd && !display.startsWith('/') && rootPrefixNeeded(display) ? './'+display : display;
          if (!a.quiet) {
            if (a.exec.length) {
              if (a.batch) {
                matchMemory.reserve(64 + rawOut.length * 2);
                matches.push(rawOut);
                if (a.batchSize && matches.length >= a.batchSize) {
                  await invoke(matches);
                  matches.length = 0;
                  matchMemory.clear();
                }
              } else await dispatch(rawOut);
            }
            else if (a.details && a.format===undefined) {
              matches.push(formatFdPath(pathTemplate,rawOut,a.pathSeparator,matchMemory));
            }
            else {
              const length = a.format === undefined ? (rawOut.length + 1) * Math.max(1, a.pathSeparator?.length ?? 1) : 0;
              // Formatting, decoration and UTF-16 buffering can exceed a flush chunk.
              outputMemory.reserve(256 + (length + path.length * 9 + (context.env.LS_COLORS?.length ?? 0) + 1) * 32);
              await emit(await output(path,rawOut,type,stat)+(a.print0 ? '\0' : '\n'));
            }
          }
          if (a.quiet || found>=a.maxResults) return true;
          if (a.prune && directory) continue;
        }
        if (directory) {
          if (a.oneFileSystem) {
            const metadata=stat ?? await statFusePath(fs,fdFilesystemPath(path),io);
            if (metadata.identityDomain===undefined || metadata.dev===undefined) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'filesystem identity is unavailable'});
            if (metadata.identityDomain!==rootStat.identityDomain || metadata.dev!==rootStat.dev) continue;
          }
          if (await walk(path,display,depth+1,local,inRepo,ancestors,prefixCwd,searchRoot,rootStat)) return true;
        }
        } catch(error) { checkBudget(); if (!isFsErrorInstance(error) || error.code === 'EFBIG' || error.code === 'EPIPE') throw error; await report(error, error.code !== 'ENOTSUP'); }
        } finally { entryMemory.clear(); }
      }
      return false;
    } finally { if (canonical !== undefined) ancestors.delete(canonical); directoryMemory.clear(); }
  };
  // Validate even on an empty tree, before any output or command effects.
  for (const pattern of a.patterns) if (pattern) await matcher.pattern(pattern,'',a.mode,a.caseMode);
  for (const pattern of a.excludes) await matcher.glob(pattern,'',false,false);
  try {
    for (const root of a.roots) {
      let validated = false;
      const rootMemory = new FdMemory(memory);
      try {
        rootMemory.reserve(128 + (context.cwd.length + root.length) * 32 + customRules.length * 16);
        checkBudget();
        const path=resolvePath(context.cwd,root);
        assertCommandRequirements(context,requirements,['metadata']);
        const rootStat=await statFusePath(fs,fdFilesystemPath(path),io);
        if (a.oneFileSystem && (rootStat.identityDomain===undefined || rootStat.dev===undefined)) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'filesystem identity is unavailable'});
        if (rootStat.type!=='directory') throw new Error(`search path '${root}' is not a directory`);
        validated = true;
        let inherited: Rule[]=[...customRules];
        let repository=false;
        if (a.ignore && (a.ignoreParent || (a.requireGit && a.ignoreVcs))) {
          const parents: string[]=[]; let parent=posixPath.dirname(path);
          if (path!=='/') { while (true) { rootMemory.reserve(64 + parent.length * 2); parents.unshift(parent); if (parent==='/') break; parent=posixPath.dirname(parent); } }
          for (const dir of parents) [inherited,repository]=await load(dir,inherited,repository,rootMemory,undefined,a.ignoreParent);
        }
        if (await walk(path,root==='.' ? '' : root,0,inherited,repository,new Set(),root==='.',path,rootStat)) break;
      } catch(error) {
        if (invocationError) throw invocationError.error;
        await report(error, validated && isFsErrorInstance(error) && !['ENOTSUP', 'EFBIG', 'EPIPE'].includes(error.code));
        if (isFsErrorInstance(error) && (error.code === 'EFBIG' || error.code === 'EPIPE')) return {exitCode: 1};
      } finally { rootMemory.clear(); }
    }
  } finally {
    await Promise.all(pending);
    checkBudget();
  }
  if (invocationError) throw invocationError.error;
  await flushEmit();
  if (a.batch && matches.length) await invoke(matches);
  if (a.details && matches.length) {
    checkBudget();
    if (!context.invoke) throw new Error('detailed listings require command invocation');
    matchMemory.reserve(128 + matches.reduce((bytes, path) => bytes + 128 + path.length * 48, 0));
    const argumentValues = getCommandArguments(context).withValues(['-lhd',...matches].map(encodeFdPath));
    const result=await context.invoke('ls',argumentValues.args,{argumentValues,cwd:context.cwd,signal});
    executionFailed ||= result.exitCode!==0;
  }
  return {exitCode: a.quiet ? found ? 0 : 1 : executionFailed || failed ? 1 : 0};
}
