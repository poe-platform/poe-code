import {afterEach} from 'node:test';
import {posix} from 'node:path';
import {createMemoryFuseFileSystem} from "@poe-platform/safe-fs/fs/memory";
import {mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory, statFusePath, readlinkFusePath} from "@poe-platform/safe-fs/runtime-core";

const stores = new Set();
export async function memory(files = {}) {
  const fs = createMemoryFuseFileSystem();
  stores.add(fs);
  for (const [path, content] of Object.entries(files)) {
    await mkdirFusePath(fs, posix.dirname(path), {recursive: true});
    await writeFuseFile(fs, path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
  }
  return fs;
}
afterEach(async () => {
  try { await Promise.all([...stores].map(fs => fs.destroy())); }
  finally { stores.clear(); }
});

export async function snapshot(fs, root = '/', binary = false) {
  const result = {};
  for (const entry of await readFuseDirectory(fs, root)) {
    const path = posix.join(root, new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(entry.name));
    const stat = await statFusePath(fs, path, {followFinal: false});
    if (stat.type === 'directory') {
      result[path] = {directory: true};
      Object.assign(result, await snapshot(fs, path, binary));
    }
    else if (stat.type === 'symlink') result[path] = {link: await readlinkFusePath(fs, path)};
    else {
      const bytes = await readFuseFile(fs, path);
      result[path] = binary ? Array.from(bytes) : new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
    }
  }
  return result;
}

export function observe(backing, settings = {}) {
  const events = [], controller = new AbortController(), paths = new Map([[backing.root, '/']]);
  const normalize = value => {
    if (paths.has(value)) return normalize(paths.get(value));
    if (typeof value === 'string' && value.includes('/exclude.') && value.endsWith('.tmp')) return value.slice(0, value.indexOf('/exclude.')) + '/exclude.ID.tmp';
    if (value instanceof Uint8Array) {
      const name = new TextDecoder().decode(value);
      return Array.from(name.startsWith('exclude.') && name.endsWith('.tmp') ? new TextEncoder().encode('exclude.ID.tmp') : value);
    }
    if (value instanceof AbortSignal) return {aborted: value.aborted};
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
    return value;
  };
  const fs = new Proxy(backing, {get(target, name) {
    const value = Reflect.get(target, name, target);
    if (typeof value !== 'function') return value;
    return async (...args) => {
      const path = ['lookup', 'mkdir', 'create', 'unlink', 'rmdir'].includes(name)
        ? posix.join(paths.get(args[0]) ?? '/', new TextDecoder().decode(args[1])) : paths.get(args[0]);
      events.push(normalize([name, path, ...args]));
      const replacement = await settings.before?.(name, args, backing, controller, path);
      const result = replacement ?? await value.apply(target, args);
      if (result?.ino !== undefined && path !== undefined) paths.set(result.ino, path);
      await settings.after?.(name, args, backing, controller, path);
      return result;
    };
  }});
  return {fs, events, controller};
}
