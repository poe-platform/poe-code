import {posixPath as path, statFusePath, readFuseFile, mkdirFusePath, writeFuseFile, renameFusePath, removeFusePath} from '@poe-code/safe-fs/runtime-core';
import {native} from './native.js';

const pendingMutations = new WeakMap();
function assertSingleLine(value, label) {
  const error = native.skillExcludeLineError(value, label);
  if (error !== null) throw new Error(error);
}
async function mutateExclude(options, runId, entries, prefix, remove) {
  const result = (pendingMutations.get(options.fs) ?? Promise.resolve()).then(async () => {
    const machine = new native.SkillExcludeMachine(runId, prefix, remove);
    const fs = options.fs;
    let request = machine.start(options.cwd), failure;
    while (request.kind !== 'done') {
      if (Object.hasOwn(request, 'error')) throw new Error(request.error);
      try {
        switch (request.kind) {
          case 'join': request = machine.path(path.join(...request.parts)); break;
          case 'resolve': request = machine.path(path.resolve(request.directory, request.target)); break;
          case 'parent': request = machine.path(path.dirname(request.path)); break;
          case 'gitStat': {
            const stat = await statFusePath(fs, request.path, {signal: options.signal, followFinal: false}), symbolic = stat.type === 'symlink';
            request = machine.stat(Boolean(symbolic), symbolic ? false : stat.type === 'directory');
            break;
          }
          case 'gitRead': case 'read': request = machine.content(new TextDecoder('utf-8', {ignoreBOM: true}).decode(await readFuseFile(fs, request.path, {signal: options.signal}))); break;
          case 'acquire':
            request = machine.advance();
            break;
          case 'entries': request = machine.entries([...entries].map(value => value === null || value === undefined ? '' : `${value}`)); break;
          case 'inspect': request = machine.stat((await statFusePath(fs, request.path, {signal: options.signal, followFinal: false})).type === 'symlink', false); break;
          case 'mkdir': await mkdirFusePath(fs, request.path, {signal: options.signal, recursive: true}); request = machine.advance(); break;
          case 'temporary': request = machine.path(`${request.path}.${crypto.randomUUID()}.tmp`); break;
          case 'write': await writeFuseFile(fs, request.path, new TextEncoder().encode(request.content), {signal: options.signal, flag: 'wx'}); request = machine.advance(); break;
          case 'rename': await renameFusePath(fs, request.from, request.to, {signal: options.signal}); request = machine.advance(); break;
          case 'cleanup': await removeFusePath(fs, request.path, {force: true}); request = machine.advance(); break;
          default: throw new Error(`Unknown native async exclude request ${request.kind}`);
        }
      } catch (error) {
        if (request.kind === 'cleanup' && failure) {
          request = machine.advance();
          continue;
        }
        if (machine.admitsMissing() && error instanceof Error && Object.hasOwn(error, 'code') && error.code === 'ENOENT') {
          request = machine.missing();
        } else {
          if (request.kind === 'write' && error instanceof Error && Object.hasOwn(error, 'code') && error.code === 'EEXIST') throw error;
          const recovery = machine.failed();
          if (recovery === null) throw error;
          failure = {error};
          request = recovery;
        }
      }
    }
    if (failure) throw failure.error;
    return request.block ?? undefined;
  });
  pendingMutations.set(options.fs, result.catch(() => undefined));
  return result;
}
export async function appendExcludeBlockAsync(options, runId, entries, opts) {
  const prefix = opts?.markerPrefix ?? 'poe-code-spawn-skills';
  assertSingleLine(runId, 'runId');
  assertSingleLine(prefix, 'markerPrefix');
  for (const entry of entries) assertSingleLine(entry, 'exclude entry');
  return mutateExclude(options, runId, entries, prefix, false);
}
export async function removeExcludeBlockAsync(options, runId, opts) {
  const prefix = opts?.markerPrefix ?? 'poe-code-spawn-skills';
  assertSingleLine(runId, 'runId');
  assertSingleLine(prefix, 'markerPrefix');
  await mutateExclude(options, runId, undefined, prefix, true);
}
