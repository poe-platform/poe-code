import {posixPath as path, statFusePath, readFuseDirectory, readFuseFile} from '@poe-code/safe-fs/runtime-core';
import {native} from './native.js';

export async function discoverSkillsAsync(directories, options) {
  const fs = options.fs;
  const machine = new native.SkillDiscoveryMachine(), skills = [];
  for (const directory of directories) {
    options.signal?.throwIfAborted();
    let request = machine.start(path.resolve(options.cwd, directory)), folder;
    while (request.kind !== 'done') {
      if (Object.hasOwn(request, 'error')) throw new Error(request.error);
      const operation = request.kind;
      try {
        switch (operation) {
          case 'root': {
            options.signal?.throwIfAborted();
            const stat = await statFusePath(fs, request.path, {signal: options.signal, followFinal: false});
            request = machine.root(stat.type === 'symlink');
            break;
          }
          case 'names': {
            const entries = await readFuseDirectory(fs, request.path, {signal: options.signal});
            request = machine.names(entries.map(entry => new TextDecoder().decode(entry.name)));
            break;
          }
          case 'child': {
            options.signal?.throwIfAborted();
            folder = path.join(request.root, request.name);
            const stat = await statFusePath(fs, folder, {signal: options.signal, followFinal: false});
            request = machine.directory(stat.type === 'directory');
            break;
          }
          case 'filePath': request = machine.file(path.join(folder, 'SKILL.md')); break;
          case 'file': {
            const stat = await statFusePath(fs, request.path, {signal: options.signal, followFinal: false});
            request = machine.regular(stat.type === 'file');
            break;
          }
          case 'read': {
            const raw = await readFuseFile(fs, request.file, {signal: options.signal});
            options.signal?.throwIfAborted();
            const content = new TextDecoder().decode(raw);
            skills.push({name: request.name, file: request.file, content});
            request = machine.loaded();
            break;
          }
          default: throw new Error(`Unknown native skill discovery request ${operation}`);
        }
      } catch (error) {
        if ((operation === 'root' || operation === 'names' || operation === 'file' || operation === 'read') &&
            error instanceof Error && Object.hasOwn(error, 'code') && error.code === 'ENOENT') {
          request = machine.missing();
        } else throw error;
      }
    }
  }
  return skills;
}
