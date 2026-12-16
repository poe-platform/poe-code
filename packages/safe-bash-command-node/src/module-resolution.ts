import { dirname, isFsError, resolvePath, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { realpathFusePath, statFusePath } from '@poe-code/safe-fs/runtime-core';

type Package = { name?: string; type?: string; main?: string; exports?: unknown; imports?: Record<string, unknown> };
type Mode = 'require' | 'import';
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Resolve only within the invocation's filesystem. Every probe shares its budget. */
export function createModuleResolver(
  fs: FuseFileSystem, signal: AbortSignal, readSource: (filename: string) => Promise<string>,
  step: () => void, libraries: ReadonlyMap<string, unknown>, builtins: ReadonlySet<string>,
) {
  const packages = new Map<string, Package | undefined>();
  const missing = (name: string, mode: Mode) => failure(mode === 'require' ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND', `Cannot find module '${name}'`);
  const stat = async (filename: string) => {
    step();
    try { return await statFusePath(fs, filename, { signal }); }
    catch (error) { if (isFsError(error, 'ENOENT') || isFsError(error, 'ENOTDIR')) return undefined; throw error; }
  };
  const realpath = async (filename: string) => { step(); return realpathFusePath(fs, filename, { signal }); };
  const readPackage = async (directory: string) => {
    if (packages.has(directory)) return packages.get(directory);
    const filename = resolvePath(directory, 'package.json');
    let value: Package | undefined;
    if ((await stat(filename))?.type === 'file') {
      const source = await readSource(filename);
      try { value = JSON.parse(source); }
      catch { throw failure('ERR_INVALID_PACKAGE_CONFIG', `Invalid package config ${filename}`); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('ERR_INVALID_PACKAGE_CONFIG', `Invalid package config ${filename}`);
    }
    packages.set(directory, value);
    return value;
  };
  const scope = async (filename: string) => {
    for (let directory = dirname(filename); ; directory = dirname(directory)) {
      if (directory.endsWith('/node_modules')) return undefined;
      const data = await readPackage(directory);
      if (data) return { directory, data };
      if (directory === '/') return undefined;
    }
  };
  const format = async (filename: string) => {
    if (filename.endsWith('.mjs')) return 'module';
    if (filename.endsWith('.cjs')) return 'commonjs';
    if (filename.endsWith('.json')) return 'json';
    const type = (await scope(filename))?.data.type;
    return type === 'module' || type === 'commonjs' ? type : undefined;
  };
  const file = async (filename: string) => {
    for (const extension of ['', '.js', '.json', '.node']) {
      const candidate = filename + extension;
      if ((await stat(candidate))?.type === 'file') return realpath(candidate);
    }
    return undefined;
  };
  const legacy = async (filename: string) => {
    const found = await file(filename);
    if (found) return found;
    if ((await stat(filename))?.type !== 'directory') return undefined;
    const data = await readPackage(filename);
    if (typeof data?.main === 'string' && data.main) {
      const main = resolvePath(filename, data.main);
      const found = await file(main) ?? await file(resolvePath(main, 'index'));
      if (found) return found;
    }
    return file(resolvePath(filename, 'index'));
  };
  const exact = async (filename: string, mode: Mode) => {
    const info = await stat(filename);
    if (info?.type === 'directory' && mode === 'import') throw failure('ERR_UNSUPPORTED_DIR_IMPORT', `Directory import '${filename}' is not supported`);
    if (info?.type !== 'file') throw missing(filename, mode);
    return realpath(filename);
  };
  const validSegments = (value: string) => {
    let decoded: string;
    try { decoded = decodeURIComponent(value); } catch { return false; }
    if (decoded.includes('\\') || decoded.includes('\0')) return false;
    return !decoded.split('/').some(segment => segment === '..' || segment === '.' || segment === 'node_modules');
  };
  const target = async (value: unknown, directory: string, mode: Mode, internal: boolean, pattern: string | undefined, seen: Set<string>): Promise<string | null | undefined> => {
    step();
    if (value === null) return null;
    if (typeof value === 'string') {
      const invalid = () => failure('ERR_INVALID_PACKAGE_TARGET', `Invalid package target '${value}' in ${directory}/package.json`);
      if (pattern !== undefined && !validSegments(pattern)) throw invalid();
      const selected = pattern === undefined ? value : value.split('*').join(pattern);
      if (!value.startsWith('./')) {
        if (!internal || value.startsWith('../') || value.startsWith('/') || value.startsWith('file:')) throw invalid();
        return resolve(selected, resolvePath(directory, 'package.json'), mode, seen);
      }
      if (!validSegments(selected.slice(2))) throw invalid();
      const lower = selected.toLowerCase();
      if (lower.includes('%2f') || lower.includes('%5c')) throw invalid();
      return exact(resolvePath(directory, decodeURIComponent(selected)), mode);
    }
    if (Array.isArray(value)) {
      if (value.length === 0) return null;
      let last: Error | null | undefined;
      for (const entry of value) {
        try {
          const result = await target(entry, directory, mode, internal, pattern, seen);
          if (result === undefined) continue;
          if (result !== null) return result;
          last = null;
        } catch (error) {
          if ((error as { code?: string }).code !== 'ERR_INVALID_PACKAGE_TARGET') throw error;
          last = error as Error;
        }
      }
      if (last instanceof Error) throw last;
      return last;
    }
    if (value && typeof value === 'object') {
      for (const [condition, entry] of Object.entries(value)) {
        if (String(Number(condition)) === condition) throw failure('ERR_INVALID_PACKAGE_CONFIG', `Numeric package condition in ${directory}`);
        if (condition !== 'default' && condition !== 'node' && condition !== mode) continue;
        const result = await target(entry, directory, mode, internal, pattern, seen);
        if (result !== undefined) return result;
      }
      return undefined;
    }
    throw failure('ERR_INVALID_PACKAGE_TARGET', `Invalid package target in ${directory}/package.json`);
  };
  const mapping = async (value: unknown, key: string, directory: string, mode: Mode, internal: boolean, seen: Set<string>) => {
    let result: string | null | undefined;
    if (!internal && (typeof value === 'string' || Array.isArray(value) || value === null)) {
      if (key === '.') result = await target(value, directory, mode, false, undefined, seen);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.keys(value);
      const subpaths = entries.filter(key => key.startsWith('.'));
      if (!internal && subpaths.length !== 0 && subpaths.length !== entries.length) throw failure('ERR_INVALID_PACKAGE_CONFIG', `Mixed package exports in ${directory}`);
      if (!internal && subpaths.length === 0) {
        if (key === '.') result = await target(value, directory, mode, false, undefined, seen);
      } else {
        const map = value as Record<string, unknown>;
        if (Object.hasOwn(map, key) && !key.includes('*')) result = await target(map[key], directory, mode, internal, undefined, seen);
        else {
          const patterns = entries.filter(entry => entry.includes('*')).sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);
          for (const entry of patterns) {
            const star = entry.indexOf('*'), prefix = entry.slice(0, star), suffix = entry.slice(star + 1);
            if (suffix.includes('*') || !key.startsWith(prefix) || !key.endsWith(suffix) || key.length < entry.length) continue;
            result = await target(map[entry], directory, mode, internal, key.slice(prefix.length, key.length - suffix.length), seen);
            break;
          }
        }
      }
    }
    if (result == null) throw failure(internal ? 'ERR_PACKAGE_IMPORT_NOT_DEFINED' : 'ERR_PACKAGE_PATH_NOT_EXPORTED', `Package ${internal ? 'import' : 'subpath'} '${key}' is not defined in ${directory}/package.json`);
    return result;
  };
  const resolve = async (name: string, parent: string, mode: Mode, seen = new Set<string>()): Promise<string> => {
    step();
    if (!name || name.includes('\0')) throw missing(name, mode);
    if (builtins.has(name.startsWith('node:') ? name.slice(5) : name)) return name;
    if (name.startsWith('node:')) throw failure('ERR_UNKNOWN_BUILTIN_MODULE', `No such built-in module: ${name}`);
    if (libraries.has(name)) return 'bundled:' + name;
    if (name.startsWith('bundled:') && libraries.has(name.slice(8))) return name;
    if (mode === 'import' && name.startsWith('file:')) {
      const url = new URL(name);
      if (url.hostname && url.hostname !== 'localhost') throw failure('ERR_INVALID_FILE_URL_HOST', 'File URL host must be empty or localhost');
      const lower = url.pathname.toLowerCase();
      if (lower.includes('%2f') || lower.includes('%5c')) throw failure('ERR_INVALID_MODULE_SPECIFIER', `Encoded path separator in '${name}'`);
      return exact(decodeURIComponent(url.pathname), mode);
    }
    if (name.startsWith('/') || name === '.' || name === '..' || name.startsWith('./') || name.startsWith('../')) {
      const filename = resolvePath(dirname(parent), name);
      if (mode === 'import') return exact(filename, mode);
      const found = await legacy(filename);
      if (!found) throw missing(name, mode);
      return found;
    }
    const owner = await scope(parent);
    if (name.startsWith('#')) {
      const id = (owner?.directory ?? '') + ':' + name;
      if (!owner || name === '#' || name.startsWith('#/') || seen.has(id)) throw failure('ERR_PACKAGE_IMPORT_NOT_DEFINED', `Package import '${name}' is not defined`);
      seen.add(id);
      return mapping(owner.data.imports, name, owner.directory, mode, true, seen);
    }
    const parts = name.split('/');
    const packageName = parts.slice(0, name.startsWith('@') ? 2 : 1).join('/');
    if (packageName.startsWith('.') || packageName.includes('%') || name.includes('\\') || packageName.startsWith('@') && (!parts[1] || parts[0] === '@')) throw failure('ERR_INVALID_MODULE_SPECIFIER', `Invalid package name '${name}'`);
    const subpath = '.' + name.slice(packageName.length);
    if (owner?.data.name === packageName && owner.data.exports != null) return mapping(owner.data.exports, subpath, owner.directory, mode, false, seen);
    for (let directory = dirname(parent); ; directory = dirname(directory)) {
      if (!directory.endsWith('/node_modules')) {
        const root = resolvePath(directory, 'node_modules/' + packageName);
        if ((await stat(root))?.type === 'directory') {
          const data = await readPackage(root);
          if (data?.exports != null) return mapping(data.exports, subpath, root, mode, false, seen);
          const filename = resolvePath(root, subpath);
          const found = mode === 'import' && subpath !== '.' ? await exact(filename, mode) : await legacy(filename);
          if (found) return found;
        }
      }
      if (directory === '/') throw missing(name, mode);
    }
  };
  return { resolve, format };
}
