import type { FileSystem } from '@poe-code/safe-fs/core';
import { createGitCommand } from '../src/index.js';
import type { CommandContext } from 'safe-bash-contracts';

export function recordFileReads(fs: NonNullable<FileSystem['fuse']>): string[] {
  const paths = new WeakMap<object, string>([[fs.root, '']]);
  const reads: string[] = [];
  const lookup = fs.lookup, read = fs.read;
  fs.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    paths.set(entry.ino, `${paths.get(parent) ?? ''}/${new TextDecoder('utf-8', { fatal: true }).decode(name)}`);
    return entry;
  };
  fs.read = async (ino, ...args) => {
    reads.push(paths.get(ino) ?? '');
    return read(ino, ...args);
  };
  return reads;
}

export function runner(fs: FileSystem, command=createGitCommand()) {
  return async (args: string[]) => {
    let stdout='', stderr='';
    const result=await command.execute({command:'git',args,cwd:'/repo',env:{},fs:fs.fuse!,
      signal:new AbortController().signal,stdin:(async function*(){})(),
      stdout:{write(bytes:Uint8Array){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext);
    return {...result,stdout,stderr};
  };
}
