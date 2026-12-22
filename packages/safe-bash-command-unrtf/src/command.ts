import { readFuseFileStream, writeFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from '@poe-code/safe-fs/core';
import { commandRuntimeIdentity, getCommandArguments, type CommandContext, type CommandDefinition } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { createBufferedOutput, readBytes, writeBytes } from 'safe-bash-contracts/io';
import { createOutputOperation, type OutputOperation } from 'safe-bash-contracts/output';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { Budget, UnrtfError, defaultUnrtfLimits, type UnrtfLimits, type UnrtfOptions } from './contracts.js';
import { renderRtf } from './render.js';
import { loadPersonality } from './configuration.js';

export interface UnrtfCommandOptions {
  format?:string; file?:string; limits?:Partial<UnrtfLimits>; quiet?:boolean; noremap?:boolean;
  profile?:UnrtfOptions['profile']; replace?:boolean; nopict?:boolean;
  inline?:boolean; simple?:boolean; searchPath?:string; help?:boolean; version?:boolean;
}
export interface UnrtfResult { readonly exitCode:0|1|10|253 }

async function executeUnrtf(context:CommandContext, configuration:UnrtfCommandOptions = {}, cli = false):Promise<UnrtfResult> {
  const controller = new AbortController(), signal = controller.signal;
  const abort = ():void => controller.abort(context.signal.reason);
  const limits = {...defaultUnrtfLimits,...configuration.limits};
  let format = configuration.format ?? 'html', file = configuration.file;
  let profile = configuration.profile, quiet = configuration.quiet, noremap = configuration.noremap;
  let nopict = configuration.nopict;
  let failed = false;
  let exitCode:UnrtfResult['exitCode'] = 0, diagnostic:string | undefined;
  let inline = configuration.inline, simple = configuration.simple, searchPath = configuration.searchPath;
  let information = configuration.help ? 'help' : configuration.version ? 'version' : undefined;
  const usage = 'Usage: unrtf [--version] [--verbose] [--help] [--nopict|-n] [--noremap] [-P config_search_path] [--html] [--text] [--vt] [--latex] [--rtf] [-t <file_with_tags>)] <filename>\n';
  const scope = {signal,...(context.registerCleanup ? {registerCleanup:context.registerCleanup.bind(context)} : {})};
  let stdout:OutputOperation | undefined, stderr:OutputOperation | undefined;
  let pending:Promise<void> = Promise.resolve(), closing:Promise<void> | undefined;
  const cleanup = ():Promise<void> => {
    if (closing) return closing;
    closing = Promise.resolve().then(async () => {
      controller.abort(new UnrtfError('E_CANCELLED','RTF invocation closed',0));
      await Promise.allSettled([pending]);
      context.signal.removeEventListener('abort',abort);
      const results = await Promise.allSettled([stdout?.close(),stderr?.close()]);
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (errors.length) throw new AggregateError(errors,'RTF invocation cleanup failed');
    });
    return closing;
  };
  context.registerCleanup?.(cleanup);
  pending = Promise.resolve().then(async () => {
    context.signal.addEventListener('abort',abort,{once:true});
    if (context.signal.aborted) abort();
    signal.throwIfAborted();
    stdout = createOutputOperation(scope,context.stdout);
    stderr = createOutputOperation(scope,context.stderr);
    const budget = new Budget({limits,signal});
    const admit = (value:string):void => {
      budget.bound('tokenBytes',value.length,0);
      budget.charge('work',value.length,0);
      const bytes = new TextEncoder().encode(value).length;
      budget.bound('tokenBytes',bytes,0); budget.charge('retainedBytes',bytes + value.length * 2,0);
    };
    let inputBytes = 0;
    const admitInput = (bytes: Uint8Array): void => {
      signal.throwIfAborted();
      context.inputBudget?.check(inputBytes += bytes.byteLength);
    };
    const selections:{name:string; path:string | undefined}[] = [];
    if (searchPath !== undefined) admit(searchPath);
    if (cli) {
      const carrier = getCommandArguments(context);
      budget.bound('tokens',carrier.args.length,0);
      file = undefined;
      let operands = false, expectFormat = false, expectPath = false;
      for (let i = 0; i < carrier.args.length; i++) {
        const projected = carrier.args[i]!; admit(projected);
        const bytes = carrier.bytes(i)!;
        budget.charge('work',bytes.length,0); budget.bound('tokenBytes',bytes.length,0);
        let arg:string;
        try { arg = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes); }
        catch { throw new UnrtfError('E_ENCODING','Arguments must be UTF-8',0); }
        if (expectPath) { searchPath = arg; expectPath = false; continue; }
        if (expectFormat || !operands && arg.startsWith('-t=')) {
          const value = expectFormat ? arg : arg.slice(3);
          if (!value) throw new UnrtfError('E_PARSE','Missing output format after -t',0);
          format = value; selections.push({name:format,path:searchPath}); expectFormat = false; continue;
        }
        if (!operands && arg === '-P') { expectPath = true; continue; }
        if (!operands && (arg === '--help' || arg === '--version')) { information = arg.slice(2); break; }
        if (!operands && arg === '-t') { expectFormat = true; continue; }
        if (!operands && arg === '--') { operands = true; continue; }
        if (operands) { if (file !== undefined) throw new UnrtfError('E_PARSE','Only one input file is supported',0); file = arg; }
        else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length) as UnrtfOptions['profile'];
        else if (arg === '--inline') inline = true;
        else if (arg === '--simple') simple = true;
        else if (arg === '--quiet') quiet = true;
        else if (arg === '--noremap') noremap = true;
        else if (arg === '--nopict' || arg === '-n') nopict = true;
        else if (arg.startsWith('--')) { format = arg.slice(2); selections.push({name:format,path:searchPath}); }
        else if (arg.startsWith('-') && arg !== '-') { diagnostic = usage; exitCode = 253; throw new UnrtfError('E_PARSE','Unknown option',0); }
        else { if (file !== undefined) throw new UnrtfError('E_PARSE','Only one input file is supported',0); file = arg; }
      }
      if (expectPath) { diagnostic = '-P needs a path argument\n'; throw new UnrtfError('E_PARSE','Missing search path',0); }
      if (expectFormat) throw new UnrtfError('E_PARSE','Missing output format after -t',0);
    } else {
      admit(format);
      if (file !== undefined) admit(file);
    }
    if (information) {
      exitCode = information === 'help' ? 253 : 0;
      const bytes = new TextEncoder().encode(information === 'help' ? usage : '0.21.10\nsearch path is: '+(searchPath ?? 'builtin')+'\n');
      budget.charge('outputBytes',bytes.length,0);
      await writeBytes(stderr.output,bytes,stderr.signal);
      return;
    }
    if (!selections.length) selections.push({name:format,path:searchPath});
    const gnu = format !== 'text' && format !== 'html' || noremap || inline || simple || selections.some(selection => selection.path !== undefined);
    if (profile === undefined && gnu) profile = 'gnu-0.21.10';
    new Budget({limits,signal,...(profile === undefined ? {} : {profile})});
    if (gnu && profile !== 'gnu-0.21.10') throw new UnrtfError('E_PROFILE','Option requires the GNU personality profile',0);
    let personality:Readonly<Record<string,string>> | undefined;
    for (const selection of selections) {
      const templates = await loadPersonality(selection.name,selection.path,context,budget,admitInput);
      if (!templates) {
        diagnostic = 'failed to find '+selection.name+'.conf in search path dirs\n';
        throw new UnrtfError('E_PROFILE','Missing personality',0);
      }
      // Built-in switches retain the existing last-format-wins contract;
      // a VFS personality overlays whichever templates were selected before it.
      if (selection.path === undefined || personality === undefined) personality = templates;
      else {
        const entries = Object.keys(personality).length + Object.keys(templates).length;
        budget.charge('work',entries,0); budget.charge('retainedBytes',entries * 32,0);
        personality = {...personality,...templates};
      }
    }
    if (file?.includes('\0')) throw new UnrtfError('E_PARSE','NUL is unavailable in VFS paths',0);
    async function* source():AsyncGenerator<Uint8Array> {
      if (file === undefined || file === '-') { for await (const bytes of readBytes(context.stdin,signal)) { admitInput(bytes); yield bytes; } return; }
      const path = resolvePath(context.cwd,file);
      for (const candidate of [path,path + '.rtf']) {
        let yielded = false;
        try {
          for await (const bytes of readBytes(readFuseFileStream(context.fs, candidate, { signal,
            chunkSize: Math.max(1, Math.min(65536, limits.inputBytes, limits.retainedBytes)),
          }), signal)) { admitInput(bytes); yielded = true; yield bytes; }
          return;
        } catch (error) {
          if (!yielded && candidate !== path && error instanceof FsError && error.code === 'ENOENT') {
            diagnostic = 'Error (line 0): Cannot open input file\n'; exitCode = 10;
          }
          if (yielded || candidate !== path || !(error instanceof FsError) || error.code !== 'ENOENT') throw error;
        }
      }
    }
    // Only the shell's terminal Capture exposes takeUtf8Output and its own
    // output budget. Unknown sinks (including older hosts) retain fragment I/O.
    const capture = context.stdout as CommandContext['stdout'] & {
      takeUtf8Output?: unknown;
      isPipeStage?: boolean;
      budget?: {hasInfiniteFsOps:boolean; bytes:number; limits:{maxOutputBytes:number}};
    };
    const captureBudget = capture.budget;
    const capacity = 16_384;
    const batch = typeof capture.takeUtf8Output === 'function' && captureBudget?.hasInfiniteFsOps === true
      && !capture.isPipeStage && !context.stdoutFile && file !== undefined && file !== '-'
      && format === 'html' && profile !== 'gnu-0.21.10' && limits.retainedBytes === Infinity && !('memoryBudget' in context && context.memoryBudget)
      ? createBufferedOutput(stdout.output,stdout.signal,capacity) : undefined;
    let pendingBytes = 0, writing = false;
    try {
      for await (const bytes of renderRtf(source(),{format,limits,signal,...(nopict === undefined ? {} : {nopict}),writePicture:async (name,data) => {
        if (batch) {
          writing = true;
          await batch.flush();
          writing = false;
          pendingBytes = 0;
        }
        await writeFuseFile(context.fs,resolvePath(context.cwd,name),data,{flag:'wx',signal});
      },...(personality === undefined ? {} : {personality}),...(inline === undefined ? {} : {inline}),...(simple === undefined ? {} : {simple}),...(quiet === undefined ? {} : {quiet}),...(noremap === undefined ? {} : {noremap}),...(profile === undefined ? {} : {profile})},budget)) {
        writing = true;
        // Admit whole renderer fragments so a finite output limit preserves
        // exactly the same partial output as the unbuffered path.
        if (batch && pendingBytes + bytes.length <= captureBudget!.limits.maxOutputBytes - captureBudget!.bytes) {
          await batch.write(bytes);
          pendingBytes = (pendingBytes + bytes.length) % capacity;
        } else {
          if (batch) { await batch.flush(); pendingBytes = 0; }
          await writeBytes(stdout.output,bytes,stdout.signal);
        }
        writing = false;
      }
    } finally {
      // Parser failures retain already-rendered output. Failed writes and closed
      // consumers must never be retried or have their original reason replaced.
      if (batch && !writing && !stdout.signal.aborted) await batch.flush();
    }
  });
  try { await pending; return {exitCode}; }
  catch (error) {
    failed = true;
    if (signal.aborted) throw error;
    if (!(error instanceof UnrtfError) && !(error instanceof FsError)) throw error;
    const message = new TextEncoder().encode(diagnostic ?? 'unrtf: ' + error.code + ': ' + error.message + '\n');
    // Diagnostics are separately bounded, so exhaustion can still be reported.
    if (message.length > limits.tokenBytes + 1024) throw error;
    if (!stderr) throw error;
    await writeBytes(stderr.output,message,stderr.signal);
    return {exitCode:exitCode || 1};
  } finally {
    await cleanup().catch((error:unknown) => { if (!failed) throw error; });
  }
}
/** Stream stdin or one literal VFS file through the strict UTF-8 profile. */
export const unrtf:(context:CommandContext, options?:UnrtfCommandOptions) => Promise<UnrtfResult> = executeUnrtf;
export function createUnrtfCommand(options:UnrtfCommandOptions = {}):CommandDefinition {
  const configuration = Object.freeze({...options,limits:Object.freeze({...options.limits})});
  return Object.freeze({name:'unrtf',runtimeIdentity:commandRuntimeIdentity,description:'Project bounded RTF byte streams using the strict UTF-8 profile',execute(context:CommandContext) { return executeUnrtf(context,configuration,true); }});
}
export const unrtfCommand = createUnrtfCommand();
export function unrtfCommands(options:UnrtfCommandOptions = {}):VirtualShellPlugin {
  const command = createUnrtfCommand(options), replace = options.replace ?? false;
  return {name:'unrtf',setup(host) { host.commands.register(command,{replace}); }};
}

export type UnrtfCommandsOptions = UnrtfCommandOptions;

export function createUnrtfCommands(options: UnrtfCommandsOptions = {}): readonly CommandDefinition[] {
    return [createUnrtfCommand(options)];
}
