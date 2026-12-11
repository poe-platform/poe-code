import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { ESLint } from 'eslint';

const require = createRequire(import.meta.url);
const eslintRequire = createRequire(require.resolve('eslint/package.json'));
const { ConfigArray } = eslintRequire('@eslint/config-array');
const supportedKeys = new Set(['name', 'files', 'ignores', 'languageOptions', 'linterOptions', 'processor', 'plugins', 'rules', 'settings', 'language']);

export function compactLiteralIgnores(patterns) {
  const result = [];
  let batch = [], length = 2;
  function flush() {
    if (batch.length > 1) result.push('{' + batch.join(',') + '}');
    else result.push(...batch);
    batch = [];
    length = 2;
  }
  for (const pattern of patterns) {
    // Only positive, unescaped literal paths can be joined without changing
    // ignore order or introducing another interpretation of glob syntax.
    const literal = pattern.includes('/') && !pattern.endsWith('/') && [...pattern].every(character => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/._-'.includes(character));
    if (!literal || batch.length === 32 || length + pattern.length + 1 > 32768) flush();
    if (!literal) result.push(pattern);
    else {
      batch.push(pattern);
      length += pattern.length + 1;
    }
  }
  flush();
  return result;
}

export function createLintSelection(root, config) {
  assert.equal(ESLint.version, '9.39.4', 'unsupported ESLint version; compatibility review required');
  assert.ok(Array.isArray(config), 'unsupported root configuration');
  let profile = [...config, { files: ['**/*.ts'] }];
  const all = [...ESLint.defaultConfig, ...profile];
  for (const entry of all) {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), 'unsupported configuration entry');
    assert.ok(Object.keys(entry).every(key => supportedKeys.has(key)), 'unsupported configuration shape');
    if (entry.files !== undefined) assert.ok(Array.isArray(entry.files) && entry.files.length > 0 && entry.files.every(pattern => typeof pattern === 'string' || (Array.isArray(pattern) && pattern.length > 0 && pattern.every(part => typeof part === 'string'))), 'unsupported files matcher');
    if (entry.ignores !== undefined) assert.ok(Array.isArray(entry.ignores) && entry.ignores.every(pattern => typeof pattern === 'string'), 'unsupported ignores matcher');
  }
  const globalIgnores = all.filter(entry => Object.hasOwn(entry, 'ignores') && Object.keys(entry).every(key => key === 'name' || key === 'ignores'));
  const hasNegations = all.some(entry => entry.ignores?.some(pattern => pattern.startsWith('!')));
  const isPlainRelative = value => value.length > 0 && !value.startsWith('/') && !value.endsWith('/') && !value.includes('//')
    && value.split('/').every(part => part !== '.' && part !== '..')
    && !/[*?[\]{}!\\]/.test(value);
  const exactIgnoredPaths = new Set();
  const ignoredDirPrefixes = new Set();
  const compacted = new Map(globalIgnores.map(entry => {
    if (hasNegations) return [entry, { ...entry, ignores: compactLiteralIgnores(entry.ignores) }];
    const remaining = [];
    for (const pattern of entry.ignores) {
      if (pattern.endsWith('/**') && isPlainRelative(pattern.slice(0, -3))) {
        ignoredDirPrefixes.add(pattern.slice(0, -3));
      } else if (isPlainRelative(pattern)) {
        exactIgnoredPaths.add(pattern);
      } else {
        remaining.push(pattern);
      }
    }
    return [entry, { ...entry, ignores: compactLiteralIgnores(remaining.length ? remaining : ['__fast_ignore_placeholder__/**']) }];
  }));
  const hasFastIgnores = exactIgnoredPaths.size > 0 || ignoredDirPrefixes.size > 0;
  const hasAncestorIgnored = relative => {
    if (ignoredDirPrefixes.has(relative) || exactIgnoredPaths.has(relative)) return true;
    let slash = relative.indexOf('/');
    while (slash !== -1) {
      const prefix = relative.slice(0, slash);
      if (ignoredDirPrefixes.has(prefix) || exactIgnoredPaths.has(prefix)) return true;
      slash = relative.indexOf('/', slash + 1);
    }
    return false;
  };
  const globalIgnoreSet = new Set(globalIgnores);
  const hasNonGlobalIgnores = all.some(entry => entry.ignores !== undefined && !globalIgnoreSet.has(entry));
  const configuredExtensions = new Set();
  const specificFilePaths = new Set();
  const wildcardDirPrefixes = new Set();
  let allFilesHaveExtension = !hasNegations && !hasNonGlobalIgnores;
  if (allFilesHaveExtension) {
    for (const entry of all) {
      if (!entry.files) continue;
      for (const item of entry.files) {
        const patterns = Array.isArray(item) ? item : [item];
        for (const p of patterns) {
          const ext = posix.extname(p);
          if (!ext || ext.includes("*") || ext.includes("?") || ext.includes("[") || ext.includes("{")) {
            allFilesHaveExtension = false;
            break;
          }
          configuredExtensions.add(ext);
          if (p === "**/*" + ext) continue;
          if (p.endsWith("/**/*" + ext)) {
            const prefix = p.slice(0, -("/**/*" + ext).length);
            if (isPlainRelative(prefix)) {
              wildcardDirPrefixes.add(prefix);
              continue;
            }
          }
          if (isPlainRelative(p)) {
            specificFilePaths.add(p);
          } else {
            allFilesHaveExtension = false;
            break;
          }
        }
      }
    }
  }
  const wildcardPrefixList = [...wildcardDirPrefixes];
  const dirExtConfigCache = new Map();
  profile = profile.map(entry => compacted.get(entry) ?? entry);
  const projection = new ConfigArray(globalIgnores.map(entry => compacted.get(entry)), { basePath: root });
  projection.normalizeSync();
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: profile, fix: false });
  let lastConfigPath = null;
  let lastConfigValue = undefined;
  const simpleRemaining = !hasNegations && !hasNonGlobalIgnores && globalIgnores.every(entry => {
    const compactedEntry = compacted.get(entry);
    return compactedEntry && compactedEntry.ignores.every(p => [
      "**/node_modules/", ".git/", "dist/**", "**/dist/**", "**/*.d.ts", "__fast_ignore_placeholder__/**"
    ].includes(p));
  });
  const isSimpleDirIgnored = rel => rel === ".git" || rel.startsWith(".git/") || rel === "dist" || rel.startsWith("dist/") || rel.endsWith("/dist") || rel.includes("/dist/") || rel === "node_modules" || rel.startsWith("node_modules/") || rel.endsWith("/node_modules") || rel.includes("/node_modules/");
  const isSimpleFileIgnored = rel => rel.endsWith(".d.ts") || isSimpleDirIgnored(rel);
  const origCalculate = eslint.calculateConfigForFile.bind(eslint);
  eslint.calculateConfigForFile = async absolute => {
    if (absolute === lastConfigPath) return lastConfigValue;
    if (absolute.startsWith(root + '/')) {
      const rel = absolute.slice(root.length + 1);
      if (hasFastIgnores && hasAncestorIgnored(rel)) {
        lastConfigPath = absolute;
        lastConfigValue = undefined;
        return undefined;
      }
      if (allFilesHaveExtension) {
        const ext = posix.extname(rel);
        if (!configuredExtensions.has(ext) || rel.endsWith('.d.ts')) {
          lastConfigPath = absolute;
          lastConfigValue = undefined;
          return undefined;
        }
        if (simpleRemaining && !isSimpleFileIgnored(rel) && !specificFilePaths.has(rel)) {
          const dirKey = wildcardPrefixList.filter(prefix => rel.startsWith(prefix + '/')).join(',') + '|' + ext;
          if (dirExtConfigCache.has(dirKey)) {
            const cachedCfg = dirExtConfigCache.get(dirKey);
            lastConfigPath = absolute;
            lastConfigValue = cachedCfg;
            return cachedCfg;
          }
          const computed = await origCalculate(absolute);
          dirExtConfigCache.set(dirKey, computed);
          lastConfigPath = absolute;
          lastConfigValue = computed;
          return computed;
        }
      }
    }
    const computed = await origCalculate(absolute);
    lastConfigPath = absolute;
    lastConfigValue = computed;
    return computed;
  };
  return Object.freeze({
    eslint,
    directoryIgnored: absolute => {
      if (absolute.startsWith(root + '/')) {
        const rel = absolute.slice(root.length + 1);
        if (hasFastIgnores && hasAncestorIgnored(rel)) return true;
        if (simpleRemaining) return isSimpleDirIgnored(rel);
      }
      return projection.isDirectoryIgnored(absolute);
    },
    async classify(absolute) {
      if (absolute.startsWith(root + '/')) {
        const rel = absolute.slice(root.length + 1);
        if (hasFastIgnores && hasAncestorIgnored(rel)) return 'ignored';
        if (simpleRemaining && isSimpleFileIgnored(rel)) return 'ignored';
        const config = await eslint.calculateConfigForFile(absolute);
        if (config !== undefined) return 'configured';
        if (simpleRemaining) return 'unconfigured';
        return projection.isFileIgnored(absolute) ? 'ignored' : 'unconfigured';
      }
      const config = await eslint.calculateConfigForFile(absolute);
      if (config !== undefined) return 'configured';
      return projection.isFileIgnored(absolute) ? 'ignored' : 'unconfigured';
    },
  });
}

