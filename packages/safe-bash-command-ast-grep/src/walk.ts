import ignore, { type Ignore } from 'ignore';
import picomatch from 'picomatch';
import { readFuseDirectory, statFusePath } from '@poe-code/safe-fs/core';
import { resolveFusePath } from '@poe-code/safe-fs/runtime-core';
import { dirname, normalizePath, pathOf, relativePath, resolvePath, type CommandContext } from 'safe-bash-contracts';
import { yieldTurn } from 'safe-bash-contracts/yield';
import type { AstGrepLimits } from './index.js';
import type { Options } from './options.js';

interface IgnoreSource {
  base: string;
  priority: number;
  matcher: Ignore;
}
interface Directory {
  rules: IgnoreSource[];
  repository: boolean;
}
interface Ancestor {
  path: string;
  parent?: Ancestor;
}

export async function* walkPaths(
  context: CommandContext,
  opts: Options,
  limits: AstGrepLimits,
  read: (path: string) => Promise<string>
): AsyncGenerator<string | undefined> {
  if (opts.stdin) { yield undefined; return; }
  const io = { signal: context.signal };
  const disabled = new Set(opts.noIgnore);
  const globs = opts.globs.map(glob => ({
    include: !glob.startsWith('!'),
    matches: picomatch(glob.startsWith('!') ? glob.slice(1) : glob, {
      dot: true, basename: !glob.includes('/')
    })
  })).reverse();
  const includeByDefault = !globs.some(glob => glob.include);
  const optionalStat = async (path: string) => {
    try { return await statFusePath(context.fs, path, { ...io, followFinal: false }); }
    catch (error) {
      context.signal.throwIfAborted();
      const code = (error as { code?: string }).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      return undefined;
    }
  };
  const optionalRead = async (path: string) => {
    const stat = await optionalStat(path);
    return stat && stat.type !== 'directory' ? read(path) : undefined;
  };
  const source = async (path: string, base: string, priority: number): Promise<IgnoreSource[]> => {
    const text = await optionalRead(path);
    return text === undefined ? [] : [{ base, priority, matcher: ignore({ ignorecase: false }).add(text) }];
  };
  let global: IgnoreSource[] = [];
  if (!disabled.has('vcs') && !disabled.has('global')) {
    const home = context.env.HOME;
    const config = context.env.XDG_CONFIG_HOME || (home ? `${home}/.config` : undefined);
    let excludes: string | undefined;
    for (const path of [home ? `${home}/.gitconfig` : undefined, config ? `${config}/git/config` : undefined]) {
      if (!path) continue;
      const text = await optionalRead(pathOf(context, path));
      let section = '';
      for (const raw of text?.split('\n') ?? []) {
        const line = raw.trim();
        if (line.startsWith('[')) section = line.toLowerCase();
        const equal = line.indexOf('=');
        if (section !== '[core]' || equal < 0 || line.slice(0, equal).trim().toLowerCase() !== 'excludesfile') continue;
        let value = line.slice(equal + 1).trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
        if (value) excludes = home && value.startsWith('~/') ? `${home}/${value.slice(2)}` : value;
        break;
      }
      if (excludes !== undefined) break;
    }
    excludes ??= config ? `${config}/git/ignore` : undefined;
    // Global patterns apply to paths relative to each search root.
    if (excludes) global = await source(pathOf(context, excludes), '', -1);
  }
  const load = async (dir: string, inherited: Directory, parents = false): Promise<Directory> => {
    const marker = !disabled.has('vcs') ? await optionalStat(`${dir}/.git`) : undefined;
    const repository = inherited.repository || marker !== undefined;
    let rules = marker ? inherited.rules.filter(rule => rule.priority === 2 || rule.priority === -1) : inherited.rules;
    if (parents && disabled.has('parent')) return { rules, repository };
    if (marker && !disabled.has('exclude')) {
      let git = `${dir}/.git`;
      if (marker.type === 'file') {
        const text = (await read(git)).split('\n', 1)[0]!.trim();
        if (text.startsWith('gitdir: ')) {
          git = resolvePath(dir, text.slice(8));
          const common = (await optionalRead(`${git}/commondir`))?.trim();
          if (common) git = resolvePath(git, common);
        }
      }
      rules = [...rules, ...await source(`${git}/info/exclude`, dir, 0)];
    }
    if (!disabled.has('vcs') && repository) rules = [...rules, ...await source(`${dir}/.gitignore`, dir, 1)];
    if (!disabled.has('dot')) rules = [...rules, ...await source(`${dir}/.ignore`, dir, 2)];
    return { rules, repository };
  };
  const seen = new Set<string>();
  let entries = 0;
  type Pending = { path: string; explicit: boolean; directory: Directory; ancestor?: Ancestor };
  for (const root of opts.paths.length ? opts.paths : ['.']) {
    const path = normalizePath(pathOf(context, root));
    let directory: Directory = { rules: global.map(rule => ({ ...rule, base: path })), repository: false };
    const parents: string[] = [];
    for (let parent = dirname(path); parent !== path; parent = dirname(parent)) {
      parents.push(parent);
      if (parents.length > limits.maxDirectoryEntries) throw new Error('directory entry limit exceeded');
      if (parent === '/') break;
    }
    for (const parent of parents.reverse()) {
      await yieldTurn(context.signal);
      directory = await load(parent, directory, true);
    }
    const pending: Pending[] = [{ path, explicit: true, directory }];
    while (pending.length) {
      await yieldTurn(context.signal);
      const item = pending.pop()!;
      const { path, explicit } = item;
      if (seen.has(path)) continue;
      seen.add(path);
      if (++entries > limits.maxDirectoryEntries) throw new Error('directory entry limit exceeded');
      const stat = await statFusePath(context.fs, path, { ...io, followFinal: opts.follow || explicit });
      const isDirectory = stat.type === 'directory';
      const match = globs.find(glob => glob.matches(relativePath(context.cwd, path)));
      if (match?.include === false) continue;
      if (!explicit && !match?.include) {
        let decision: boolean | undefined;
        let priority = -Infinity;
        for (const rule of item.directory.rules) {
          if (rule.priority < priority || (rule.priority < 2 && !item.directory.repository)) continue;
          const relative = relativePath(rule.base, path);
          if (!relative || relative === '..' || relative.startsWith('../')) continue;
          const result = rule.matcher.test(relative + (isDirectory ? '/' : ''));
          if (result.ignored || result.unignored) {
            decision = result.ignored;
            priority = rule.priority;
          }
        }
        if (decision === true) continue;
        if (decision === undefined && !disabled.has('hidden') && path.slice(path.lastIndexOf('/') + 1).startsWith('.')) continue;
      }
      if (isDirectory) {
        let ancestor = item.ancestor;
        if (opts.follow) {
          const resolved = await resolveFusePath(context.fs, path, io);
          let canonical: string;
          try { canonical = new TextDecoder('utf-8', { fatal: true }).decode(resolved.canonicalPath.bytes()); }
          finally { await resolved.forget(); }
          for (let parent = ancestor; parent; parent = parent.parent) {
            if (parent.path === canonical) throw new Error(`filesystem loop at '${path}'`);
          }
          ancestor = { path: canonical, ...(ancestor ? { parent: ancestor } : {}) };
        }
        const children = (await readFuseDirectory(context.fs, path, {
          ...io, maxEntries: limits.maxDirectoryEntries - entries
        })).map(child => new TextDecoder('utf-8', { fatal: true }).decode(child.name));
        if (entries + pending.length + children.length > limits.maxDirectoryEntries)
          throw new Error('directory entry limit exceeded');
        const directory = await load(path, item.directory);
        for (const child of children.sort((a, b) => b.localeCompare(a))) {
          pending.push({ path: normalizePath(path + '/' + child), explicit: false, directory,
            ...(ancestor ? { ancestor } : {}) });
        }
      } else if (stat.type === 'file' && (match?.include ?? (explicit || includeByDefault))) yield path;
    }
  }
}
