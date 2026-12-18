import { decodeFdPath, encodeFdPath, fdFilesystemPath } from './paths.js';
import { createFdOutput } from './output.js';
import { ownerFilter } from './ownership.js';
import { FdUsageError } from './errors.js';
import { assertCommandRequirements } from 'safe-bash-contracts/command-requirements';
import { fdTemplate, formatFdPath } from './templates.js';
export { formatFdPath } from './templates.js';
import { commandRuntimeIdentity, getCommandArguments, writeBytes, FsError, type CommandHandler, type CommandContext, type CommandDefinition, type CommandResult } from 'safe-bash-contracts';
import { resolvePath, posixPath, FsError as CoreFsError, type FuseStat } from '@poe-code/safe-fs/core';
import { statFusePath, resolveFusePath, readFuseFile, iterateFuseDirectory } from '@poe-code/safe-fs/runtime-core';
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
const ignoreDecoder = new TextDecoder("utf-8");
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
function timestamp(source: string, now: number): number {
  const duration=/^(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?|h|hours?|d|days?|w|weeks?)$/iu.exec(source);
  if (duration) {
    const unit=duration[2]!.toLowerCase(); const factor=unit==='ms' ? 1 : ({s:1000,m:60000,h:3600000,d:86400000,w:604800000} as Record<string,number>)[unit[0]!]!;
    return now-Number(duration[1])*factor;
  }
  const value=source.startsWith('@') ? Number(source.slice(1))*1000 : Date.parse(source); if (!Number.isFinite(value)) throw new FdUsageError(`invalid time '${source}'`); return value;
}
export function createFdCommandWithMatcher(scope: FdMatchingScope, options: FdCommandOptions = {}): CommandDefinition {
  const maxEntries=options.limits?.maxEntries ?? options.maxEntries ?? Infinity;
  for (const [name,value] of Object.entries({...options,...options.limits})) if (name.startsWith('max') && value!==undefined && value!==Infinity && (typeof value!=='number' || !Number.isSafeInteger(value) || value<1)) throw new Error(`${name} must be a positive safe integer or Infinity`);
  return { name:'fd', runtimeIdentity:commandRuntimeIdentity, filesystemRequirements:requirements, description:'Find files and directories in the virtual filesystem', async execute(context) {
    const caller = context;
    let exhausted: { reason: unknown } | undefined;
    const checkBudget = () => {
      if (exhausted) throw exhausted.reason;
      caller.signal.throwIfAborted();
      try { caller.checkBudget?.(); }
      catch (reason) { exhausted = { reason }; throw reason; }
    };
    const checkedContext = { ...context, checkBudget };
    try {
      checkBudget();
      const carrier=getCommandArguments(context);
      const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
      for (let i=0;i<context.args.length;i++) decoder.decode(carrier.bytes(i)!);
      const args=parseFdArguments(context.args);
      if (args.help || args.version) {
        await writeBytes(context.stdout,new TextEncoder().encode(args.version ? 'fd (safe-bash)\n' : 'Usage: fd [OPTIONS] [PATTERN] [PATH ...]\nPatterns: --regex, -g --glob, -F --fixed-strings\n          -s --case-sensitive, -i --ignore-case, -p --full-path, --and PATTERN\nFilters: -e EXT, -t TYPE, -E GLOB, -d DEPTH, --min-depth N, --exact-depth N, -S SIZE\n         --changed-within/--newer TIME, --changed-before/--older TIME\n         -o USER:GROUP, -1, --max-results N, -q\nTraversal: --one-file-system/--mount/--xdev, --search-path PATH\n           --prune, --ignore-file PATH, --show-errors\nVisibility: -H/--no-hidden, -I/--ignore, --no-ignore-vcs/--ignore-vcs\n            --no-ignore-parent, -u, -L/--no-follow\nOutput: -c/--color WHEN, --hyperlink[=WHEN], --strip-cwd-prefix[=WHEN]\n        -0, -a/--relative-path, -l, --format FORMAT\n        -x COMMAND ... ;, -X COMMAND ... ;\n'),context.signal);
        return {exitCode:0};
      }
      const searchContext=args.baseDirectory===undefined ? checkedContext : {...checkedContext,cwd:resolvePath(context.cwd,args.baseDirectory)};
      return await scope(searchContext, matcher => find(searchContext,args,matcher,maxEntries,options.maxIgnoreFileBytes ?? Infinity, options.limits?.maxDepth ?? options.maxDepth ?? Infinity, options.execute));
    } catch(error) {
      checkBudget();
      await writeBytes(context.stderr,new TextEncoder().encode(`fd: ${error instanceof Error ? error.message : 'internal error'}\n`),context.signal);
      return {exitCode:error instanceof FdUsageError ? 2 : 1};
    }
  }};
}
async function find(context: CommandContext & { checkBudget: () => void }, a: FdArguments, matcher: FdMatcher, maximum: number,maxIgnoreFileBytes: number,maxDepth: number,execute?: CommandHandler): Promise<CommandResult> {
  const signal=context.signal, fs=context.fs, io={signal}, checkBudget=context.checkBudget;
  const sizes=a.sizes.map(sizeFilter), now=Date.now(), within=a.within===undefined ? -Infinity : timestamp(a.within,now), before=a.before===undefined ? Infinity : timestamp(a.before,now);
  const output=createFdOutput(context,a);
  const owner=a.owner===undefined ? undefined : await ownerFilter(a.owner,context);
  const matches: string[]=[]; let visited=0, found=0, failed=false, executionFailed=false;
  let emitPending = "";
  const flushEmit = async () => {
    checkBudget();
    if (emitPending.length > 0) {
      const chunk = emitPending;
      emitPending = "";
      await writeBytes(context.stdout, encodeFdPath(chunk), signal);
    }
  };
  const emit = async (text: string) => {
    checkBudget();
    emitPending += text;
    if (emitPending.length >= 16384) await flushEmit();
  };
  const report = async (error: unknown, traversal = false) => {
    checkBudget();
    await flushEmit();
    if (traversal && !a.showErrors) return;
    if (!traversal) failed = true;
    await writeBytes(context.stderr, sharedEncoder.encode(`fd: ${error instanceof Error ? error.message : 'filesystem error'}\n`), signal);
  };
  const pending = new Set<Promise<void>>();
  let invocationError: { error: unknown } | undefined;
  const invoke=async (paths: string[]) => {
    for (const template of a.exec) {
      checkBudget();
      const command: string[]=[]; let placeholder=false;
      for (const token of template) {
        const has=fdTemplate(token).count>0; placeholder ||= has;
        if (has) for (const path of paths) command.push(formatFdPath(token,path)); else command.push(formatFdPath(token,''));
      }
      if (!placeholder) command.push(...paths);
      const argumentValues = getCommandArguments(context).withValues(command.slice(1).map(encodeFdPath));
      const result=context.invoke ? await context.invoke(command[0]!,argumentValues.args,{argumentValues,cwd:context.cwd,stdin:(async function*(){})(),stdinIsDefault:true,signal}) : execute ? await execute({...context,command:command[0]!,args:argumentValues.args,argumentValues,stdin:(async function*(){})()}) : (()=>{throw new Error('command invocation is unavailable');})();
      if (result.exitCode!==0) {
        executionFailed = true;
        if (!a.batch) break;
      }
    }
  };
  const dispatch = async (path: string) => {
    if (invocationError) throw invocationError.error;
    const task = invoke([path]).catch(error => { invocationError ??= { error }; }).finally(() => { pending.delete(task); });
    pending.add(task);
    if (pending.size >= a.threads) await Promise.race(pending);
    checkBudget();
  };
  const readRules = async (path: string, base: string, priority: number, optional=false): Promise<Rule[]> => {
    checkBudget();
    assertCommandRequirements(context,requirements,['ignore']);
    let bytes: Uint8Array;
    try { bytes=await readFuseFile(fs,fdFilesystemPath(path),{signal,...(Number.isFinite(maxIgnoreFileBytes) ? {maxBytes:maxIgnoreFileBytes} : {})}); }
    catch(error) {
      checkBudget();
      if (optional && isFsErrorInstance(error) && (error.code==='ENOENT' || error.code==='EISDIR' || error.code==='ENOTDIR')) return [];
      throw error;
    }
    checkBudget();
    const text=ignoreDecoder.decode(bytes);
    // Replacement characters cannot be compiled by the ignore matcher. Drop
    // malformed lines while preserving valid rules from the same file.
    const validLines=text.split('\n').filter(line=>!line.includes('\uFFFD')).join('\n');
    return (await matcher.ignores(validLines)).map(rule => ({base,priority,...rule}));
  };
  // Local fd/ignore/git rules outrank repository excludes, then global and
  // explicit files. Later files and deeper directories win within each tier.
  const customRules: Rule[] = [];
  if (a.ignore && a.ignoreGlobal) {
    const config=context.env.XDG_CONFIG_HOME || (context.env.HOME ? posixPath.join(context.env.HOME,'.config') : undefined);
    if (config) for (const rule of await readRules(resolvePath(context.cwd,posixPath.join(config,'fd/ignore')),context.cwd,-2,true)) customRules.push(rule);
  }
  for (const file of a.ignoreFiles)
    for (const rule of await readRules(resolvePath(context.cwd,file),context.cwd,-2)) customRules.push(rule);
  const load=async (dir: string, inherited: Rule[], repository: boolean, present?: ReadonlySet<string>, read=true): Promise<[Rule[], boolean]> => {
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
    const rules=root ? inherited.filter(rule=>rule.priority!==0 && rule.priority!==-1) : [...inherited];
    if (root) for (const rule of await readRules(posixPath.join(dir,'.git/info/exclude'),dir,-1,true)) rules.push(rule);
    for (const [name,priority] of [['.gitignore',0],['.ignore',1],['.fdignore',2]] as const) {
      if (name==='.gitignore' && (!a.ignoreVcs || (a.requireGit && !repository))) continue;
      if (present && !present.has(name)) continue;
      const path=posixPath.join(dir,name);
      for (const rule of await readRules(path,dir,priority,true)) rules.push(rule);
    }
    return [rules,repository];
  };
  const accepted=async(path: string,name: string,directory: boolean,rules: Rule[],searchRoot: string): Promise<boolean> => {
    if (!a.hidden && name.startsWith('.')) return false;
    for (const pattern of a.excludes) if (await matcher.glob(pattern,path.slice(searchRoot==='/' ? 1 : searchRoot.length+1),directory,true) || await matcher.glob(pattern,name,directory,true)) return false;
    let ignored=false, priority=-Infinity;
    for (const rule of rules) if (rule.priority>=priority && await matcher.glob(rule.pattern,path.slice(rule.base==='/' ? 1 : rule.base.length+1),directory,true)) { ignored=!rule.include; priority=rule.priority; }
    return !ignored;
  };
  const selected=async(path: string,name: string,type: FuseStat['type'],depth: number,stat?: FuseStat): Promise<boolean> => {
    if (depth<a.minDepth || depth>a.maxDepth) return false;
    if (a.extensions.length && !a.extensions.some(e=>name.toLowerCase().endsWith('.'+e.toLowerCase()))) return false;
    for (const pattern of a.patterns) if (pattern && !await matcher.pattern(pattern,a.fullPath ? path : name,a.mode,a.caseMode)) return false;
    const ordinary=a.types.filter(t=>t!=='empty' && t!=='executable');
    const executable=a.types.includes('executable') && type==='file';
    if ((ordinary.length || a.types.includes('executable')) && !ordinary.includes(type) && !executable) return false;
    if (sizes.length && type!=='file') return false;
    if (a.types.includes('empty')) {
      if (type==='directory') {
        for await (const entry of iterateFuseDirectory(fs,fdFilesystemPath(path),io)) { void entry; return false; }
      } else if (type!=='file') return false;
    }
    if (owner || executable || (a.types.includes('empty') && type==='file') || sizes.length || a.within!==undefined || a.before!==undefined) {
      assertCommandRequirements(context,requirements,['metadata']);
      const metadata=stat ?? await statFusePath(fs,fdFilesystemPath(path),{...io,followFinal:false});
      if (owner && !owner(metadata,path)) return false;
      if (executable) {
        if (metadata.mode===undefined) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'executable mode is unavailable'});
        if (!ordinary.includes(type) && !(metadata.mode&0o111)) return false;
      }
      if (a.types.includes('empty') && type==='file' && metadata.size!==0n) return false;
      if (!sizes.every(filter=>filter(metadata.size))) return false;
      if (a.within!==undefined || a.before!==undefined) {
        if (metadata.mtimeNs===undefined) throw new FsError('ENOTSUP',{path,syscall:'getattr',message:'modification time is unavailable'});
        if (Number.isFinite(within) && metadata.mtimeNs<=BigInt(Math.trunc(within*1e6)) || Number.isFinite(before) && metadata.mtimeNs>=BigInt(Math.trunc(before*1e6))) return false;
      }
    }
    return true;
  };
  const canonicalPath = async (path: string): Promise<string> => {
    checkBudget();
    const entry = await resolveFusePath(fs, fdFilesystemPath(path), io);
    try { return decodeFdPath(entry.canonicalPath.bytes()); }
    finally { await entry.forget(); }
  };
  const walk=async(dir: string,label: string,depth: number,rules: Rule[],repository: boolean,ancestors: Set<string>,prefixCwd: boolean,searchRoot: string,rootStat: FuseStat): Promise<boolean> => {
    checkBudget(); if (depth > maxDepth) throw new Error('traversal depth limit exceeded'); if (depth>=a.maxDepth) return false;
    assertCommandRequirements(context,requirements,['metadata','directory']);
    const canonical=await canonicalPath(dir);
    if (ancestors.has(canonical)) throw new Error(`filesystem loop at '${label}'`);
    ancestors.add(canonical);
    try {
      const entries: { name: string; type: FuseStat['type'] }[] = [];
      const present = new Set<string>();
      try {
        for await (const entry of iterateFuseDirectory(fs,fdFilesystemPath(dir),{signal,...(Number.isFinite(maximum) ? {maxEntries:maximum-visited} : {})})) {
          checkBudget();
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
      const [local,inRepo]=await load(dir,rules,repository,present);
      entries.sort((l,r)=>{ checkBudget(); return l.name<r.name ? -1 : l.name>r.name ? 1 : 0; });
      for (const entry of entries) {
        checkBudget();
        if (++visited>maximum) throw new Error('filesystem entry limit exceeded');
        if ((visited&1023)===0) { await new Promise<void>(resolve=>setTimeout(resolve,0)); checkBudget(); }
        const path=posixPath.join(dir,entry.name), display=label ? label+(label.endsWith('/') ? '' : '/')+entry.name : entry.name;
        try {
        let type=entry.type, stat: FuseStat | undefined;
        if (type==='symlink' && a.follow) {
          assertCommandRequirements(context,requirements,['metadata']);
          try { stat=await statFusePath(fs,fdFilesystemPath(path),io); type=stat.type; } catch(error) { checkBudget(); if (!(isFsErrorInstance(error) && error.code==='ENOENT')) throw error; }
          if (type==='directory' && ancestors.has(await canonicalPath(path))) continue;
        }
        const directory=type==='directory';
        if (!await accepted(path,entry.name,directory,local,searchRoot)) continue;
        if (await selected(path,entry.name,type,depth+1,stat)) {
          found++; const rawOut=a.absolute ? path : !a.stripCwdPrefix && prefixCwd && !display.startsWith('/') && rootPrefixNeeded(display) ? './'+display : display;
          const out=a.pathSeparator!==undefined ? rawOut.replaceAll('/',a.pathSeparator) : rawOut;
          if (!a.quiet) {
            if (a.exec.length) {
              if (a.batch) {
                matches.push(out);
                if (a.batchSize && matches.length >= a.batchSize) {
                  await invoke(matches);
                  matches.length = 0;
                }
              } else await dispatch(out);
            }
            else if (a.details && a.format===undefined) matches.push(out);
            else await emit(await output(path,rawOut,type,stat)+(a.print0 ? '\0' : '\n'));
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
      }
      return false;
    } finally { ancestors.delete(canonical); }
  };
  // Validate even on an empty tree, before any output or command effects.
  for (const pattern of a.patterns) if (pattern) await matcher.pattern(pattern,'',a.mode,a.caseMode);
  for (const pattern of a.excludes) await matcher.glob(pattern,'',false,false);
  try {
    for (const root of a.roots) {
      let validated = false;
      try {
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
          if (path!=='/') { while (true) { parents.unshift(parent); if (parent==='/') break; parent=posixPath.dirname(parent); } }
          for (const dir of parents) [inherited,repository]=await load(dir,inherited,repository,undefined,a.ignoreParent);
        }
        if (await walk(path,root==='.' ? '' : root,0,inherited,repository,new Set(),root==='.',path,rootStat)) break;
      } catch(error) {
        if (invocationError) throw invocationError.error;
        await report(error, validated && isFsErrorInstance(error) && !['ENOTSUP', 'EFBIG', 'EPIPE'].includes(error.code));
        if (isFsErrorInstance(error) && (error.code === 'EFBIG' || error.code === 'EPIPE')) return {exitCode: 1};
      }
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
    const argumentValues = getCommandArguments(context).withValues(['-ld',...matches].map(encodeFdPath));
    const result=await context.invoke('ls',argumentValues.args,{argumentValues,cwd:context.cwd,signal});
    executionFailed ||= result.exitCode!==0;
  }
  return {exitCode: a.quiet ? found ? 0 : 1 : executionFailed || failed ? 1 : 0};
}
