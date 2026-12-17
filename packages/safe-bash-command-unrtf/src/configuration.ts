import { resolvePath } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { readFuseFileStream } from 'safe-bash-contracts/filesystem';
import { readBytes } from 'safe-bash-contracts/io';
import { Budget, UnrtfError } from './contracts.js';
import { personalities } from './personalities.js';

/** GNU tab-indented definitions. Templates are data, never executable code. */
export function parsePersonality(source:string, budget:Budget):Record<string,string> {
  const result:Record<string,string> = Object.create(null);
  let name:string | undefined, value = '', lines = 0;
  const finish = ():void => {
    if (name === undefined) return;
    budget.charge('tokens',1,0);
    budget.charge('retainedBytes',(name.length + value.length) * 2 + 32,0);
    let key = name;
    if (key.startsWith('<U') && key.endsWith('>')) {
      const code = Number('0x'+key.slice(2,-1));
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff)
        throw new UnrtfError('E_ENCODING','Invalid personality Unicode alias',0);
      key = '<U'+code.toString(16).toUpperCase()+'>';
    }
    result[key] = value;
  };
  for (let start = 0; start < source.length;) {
    let end = source.indexOf('\n',start);
    if (end < 0) end = source.length;
    budget.bound('tokenBytes',end - start, start);
    const line = source.slice(start,end);
    budget.bound('tokenBytes',new TextEncoder().encode(line).length,start);
    budget.charge('work',end - start + 1,start);
    start = end + 1;
    if (line.startsWith('#')) continue;
    if (!line.startsWith('\t')) {
      finish(); name = line || undefined; value = ''; lines = 0;
      continue;
    }
    if (name === undefined) throw new UnrtfError('E_PARSE','Personality value has no name',start);
    if (lines++) value += '\n';
    for (let i = 1; i < line.length; i++) {
      const char = line[i]!;
      if (char === '\\' && i + 1 < line.length) {
        const next = line[++i]!;
        value += next === 'n' ? '\n' : next;
      } else if (char === '<' && line[i+1] === 'U') {
        const close = line.indexOf('>',i+2), digits = line.slice(i+2,close);
        const code = Number('0x'+digits);
        if (close < 0 || !digits || !Number.isInteger(code) || code < 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff)
          throw new UnrtfError('E_ENCODING','Invalid personality Unicode escape',start);
        value += String.fromCodePoint(code); i = close;
      } else value += char;
      budget.bound('tokenBytes',value.length, start);
    }
  }
  finish();
  return result;
}

export async function loadPersonality(name:string, searchPath:string | undefined, context:CommandContext, budget:Budget, admitInput:(bytes:Uint8Array) => void):Promise<Readonly<Record<string,string>> | undefined> {
  if (name.includes('\0') || searchPath?.includes('\0')) throw new UnrtfError('E_PARSE','NUL is unavailable in VFS paths',0);
  if (searchPath === undefined) return Object.hasOwn(personalities,name) ? personalities[name] : undefined;
  for (const directory of searchPath.split(':')) {
    if (!directory) continue;
    const path = resolvePath(context.cwd,directory+'/'+name+'.conf');
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let source = '', retained = 0, acquired = false;
    try {
      for await (const bytes of readBytes(readFuseFileStream(context.fs,path,{
        signal:budget.options.signal,
        chunkSize:Math.max(1,Math.min(65536,budget.options.limits.inputBytes,budget.options.limits.retainedBytes)),
      }),budget.options.signal)) {
        acquired = true;
        admitInput(bytes);
        budget.charge('inputBytes',bytes.length,0);
        budget.charge('work',bytes.length,0);
        budget.charge('retainedBytes',bytes.length * 3,0); retained += bytes.length * 3;
        source += decoder.decode(bytes,{stream:true});
      }
      source += decoder.decode();
      return parsePersonality(source,budget);
    } catch (error) {
      if (!acquired && error instanceof FsError && error.code === 'ENOENT') continue;
      if (error instanceof TypeError) throw new UnrtfError('E_ENCODING','Personality must be UTF-8',0);
      throw error;
    } finally { budget.release('retainedBytes',retained); }
  }
  return undefined;
}
