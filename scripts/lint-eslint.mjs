import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, matchesGlob } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createLintSelection } from './lint-selection.mjs';

const require = createRequire(import.meta.url);
const eslintPackage = require.resolve('eslint/package.json');

function selectDirectories(directories) {
  for (const directory of directories) {
    assert.ok(typeof directory === 'string' && directory.split('/').every(part => part && part !== '.' && part !== '..')
      && !directory.includes('\\'), 'Lint scopes must be literal paths relative to the repository: ' + directory);
  }
  return [...new Set(directories)].filter(directory => !directories.some(parent => directory.startsWith(parent + '/')));
}

export function parseLintArguments(argv) {
  const args = [...argv];
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] === '--max-warnings' && args[index + 1] === '-1') args.splice(index, 2, '--max-warnings=-1');
  }
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: { format: { type: 'string', short: 'f', default: 'stylish' }, 'max-warnings': { type: 'string', default: '-1' }, 'no-cache': { type: 'boolean', default: false }, engine: { type: 'string' } } });
  assert.ok(values.format === 'stylish' || values.format === 'json', 'only built-in stylish/json formatters are supported');
  assert.ok(values.engine === undefined || ['eslint', 'oxlint'].includes(values.engine), 'unsupported lint engine');
  const maximum = values['max-warnings'];
  assert.ok(maximum === '-1' || (maximum.length > 0 && [...maximum].every(character => '0123456789'.includes(character))), 'invalid max-warnings');
  const maxWarnings = Number(maximum);
  assert.ok(Number.isSafeInteger(maxWarnings), 'invalid max-warnings');
  return Object.freeze({ format: values.format, maxWarnings, ...(values['no-cache'] ? { cache: false } : {}), ...(values.engine !== undefined ? { engine: values.engine } : {}), ...(positionals.length ? { directories: selectDirectories(positionals) } : {}) });
}

export async function lintRoot({ root, config, fileSystem = fs, maxWarnings = -1, diagnosticsCache, nativeBackend, independentPackages = [], directories = [] }) {
  const selection = createLintSelection(root, config);
  const results = [];
  const nativeSubjects = [];
  const scope = { configured: 0, linted: 0, ignored: 0, unconfigured: 0, ignoredDirectories: 0 };
  let cacheHits = 0;
  let parsingMs = 0;
  let failure = null;
  let activePath = '';
  const startedAt = performance.now();
  async function visit(directory) {
    const entries = fileSystem.readdirSync(root + '/' + directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const child = directory ? directory + '/' + entry.name : entry.name;
      activePath = child;
      const absolute = root + '/' + child;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if ((!directories.length && independentPackages.includes(child)) || selection.directoryIgnored(absolute)) scope.ignoredDirectories++;
        else await visit(child);
        continue;
      }
      await lintFile(child);
    }
  }
  async function lintFile(child) {
    const absolute = root + '/' + child;
    const classification = await selection.classify(absolute);
    if (classification !== 'configured') {
      scope[classification]++;
      return;
    }
    const stat = fileSystem.lstatSync(absolute);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024, 'Lint input must be a regular file below 16 MiB: ' + child);
    const bytes = fileSystem.readFileSync(absolute);
    scope.configured++;
    const subject = diagnosticsCache || nativeBackend ? { filename: absolute, bytes, configuration: await selection.eslint.calculateConfigForFile(absolute) } : undefined;
    const cached = subject && diagnosticsCache?.read(subject);
    if (!cached && nativeBackend?.admit(subject)) {
      nativeSubjects.push(subject);
      return;
    }
    const started = performance.now();
    const linted = cached ? [cached] : await selection.eslint.lintText(bytes.toString('utf8'), { filePath: absolute, warnIgnored: false });
    parsingMs += performance.now() - started;
    assert.ok(linted.length === 1 && linted[0].filePath === absolute, 'Lint result path changed');
    if (cached) cacheHits++;
    else if (subject) diagnosticsCache?.save(subject, linted[0]);
    results.push(linted[0]);
    scope.linted++;
  }
  try {
    assert.ok(Number.isSafeInteger(maxWarnings) && maxWarnings >= -1, 'invalid max-warnings');
    const selected = selectDirectories(directories);
    if (!selected.length) await visit('');
    for (const directory of selected) {
      let ancestor = '', ignored = false, stat;
      for (const part of directory.split('/')) {
        ancestor = ancestor ? ancestor + '/' + part : part;
        activePath = ancestor;
        stat = fileSystem.lstatSync(root + '/' + ancestor);
        assert.ok(!stat.isSymbolicLink() && (stat.isDirectory() || (ancestor === directory && stat.isFile())), 'Lint scope must be a file or directory without symlink ancestors: ' + directory);
        if (stat.isDirectory() && selection.directoryIgnored(root + '/' + ancestor)) {
          scope.ignoredDirectories++;
          ignored = true;
          break;
        }
      }
      if (!ignored) {
        if (stat.isDirectory()) await visit(directory);
        else await lintFile(directory);
      }
    }
    if (nativeSubjects.length) {
      const started = performance.now();
      const linted = await nativeBackend.lint(nativeSubjects);
      parsingMs += performance.now() - started;
      assert.equal(linted.length, nativeSubjects.length, 'Native lint subject count changed');
      for (const [index, result] of linted.entries()) {
        assert.equal(result.filePath, nativeSubjects[index].filename, 'Native lint subject identity changed');
        diagnosticsCache?.save(nativeSubjects[index], result);
        results.push(result);
        scope.linted++;
      }
    }
    diagnosticsCache?.flush();
  } catch (error) {
    failure = { path: activePath, message: error instanceof Error ? error.message : String(error) };
  }
  results.sort((left, right) => left.filePath.localeCompare(right.filePath));
  const errorCount = results.reduce((count, result) => count + result.errorCount, 0);
  const warningCount = results.reduce((count, result) => count + result.warningCount, 0);
  const tooManyWarnings = maxWarnings >= 0 && warningCount > maxWarnings;
  return { eslint: selection.eslint, results, scope, complete: failure === null, failure, errorCount, warningCount, tooManyWarnings,
    exitCode: failure ? 2 : errorCount > 0 || tooManyWarnings ? 1 : 0,
    cacheHits, timings: { traversalMs: Math.round(performance.now() - startedAt), parsingMs: Math.round(parsingMs) } };
}

export async function printLintResult(result, options, stdout, stderr) {
  assert.ok(options.format === 'stylish' || options.format === 'json', 'unsupported formatter');
  if (result.eslint) {
    const formatterPath = dirname(eslintPackage) + '/lib/cli-engine/formatters/' + options.format + '.js';
    const formatter = await result.eslint.loadFormatter(formatterPath);
    const metadata = result.tooManyWarnings ? { maxWarningsExceeded: { maxWarnings: options.maxWarnings, foundWarnings: result.warningCount } } : {};
    const text = await formatter.format(result.results, metadata);
    if (text) stdout.write(text + '\n');
  }
  if (result.tooManyWarnings && result.errorCount === 0) stderr.write('ESLint found too many warnings (maximum: ' + options.maxWarnings + ').\n');
  stderr.write(JSON.stringify({ complete: result.complete, exitCode: result.exitCode, errorCount: result.errorCount, warningCount: result.warningCount, scope: result.scope, failure: result.failure, timings: result.timings, cacheHits: result.cacheHits }) + '\n');
}

export async function main({ argv = process.argv.slice(2), root = fileURLToPath(new URL('../', import.meta.url)).slice(0, -1), fileSystem = fs, loadConfig, stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
      const options = parseLintArguments(argv);
      const packageBytes = fileSystem.readFileSync(root + '/package.json');
      const configBytes = fileSystem.readFileSync(root + '/eslint.config.js');
      const initializationStarted = performance.now();
      const module = await (loadConfig ? loadConfig() : import(pathToFileURL(root + '/eslint.config.js').href));
      const workspaces = JSON.parse(packageBytes.toString('utf8')).workspaces;
      const independentPackages = !options.directories && Array.isArray(workspaces) && fileSystem.existsSync(root + '/packages')
        ? fileSystem.readdirSync(root + '/packages', { withFileTypes: true }).filter(entry => entry.isDirectory())
          .map(entry => 'packages/' + entry.name).filter(directory => !workspaces.some(pattern => matchesGlob(directory, pattern)))
        : [];
      const initializationMs = Math.round(performance.now() - initializationStarted);
      const effectiveEngine = options.engine ?? (fileSystem === fs ? 'oxlint' : 'eslint');
      let diagnosticsCache;
      if (options.cache !== false && fileSystem === fs) {
        const { createCheckCache } = await import('./check-cache.mjs');
        const { createLintDiagnosticsCache } = await import('./lint-diagnostics-cache.mjs');
        const parsedPackage = JSON.parse(packageBytes.toString('utf8'));
        const lintDependencies = Object.fromEntries(
          Object.entries({ ...parsedPackage.dependencies, ...parsedPackage.devDependencies })
            .filter(([name]) => name.includes('eslint') || name === 'oxlint' || name === 'globals' || name === 'typescript')
            .sort(([a], [b]) => a.localeCompare(b))
        );
        const salt = createHash('sha256').update(configBytes).update(JSON.stringify(lintDependencies))
          .update(effectiveEngine).update(JSON.stringify(process.versions)).digest('hex');
        diagnosticsCache = createLintDiagnosticsCache({ root, store: createCheckCache(), salt, batchMode: true });
      }
      let nativeBackend;
      if (effectiveEngine === 'oxlint') {
        const binary = dirname(require.resolve('oxlint/package.json')) + '/bin/oxlint';
        const catalogue = spawnSync(process.execPath, [binary, '--rules', '--format=json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
        if (catalogue.status === 0) {
          const { createNativeLintBackend } = await import('./native-lint-backend.mjs');
          const confirmationEngine = createLintSelection(root, module.default).eslint;
          nativeBackend = createNativeLintBackend({
            root, fileSystem, catalogue: JSON.parse(catalogue.stdout),
            invoke: async (args, settings) => spawnSync(process.execPath, [binary, ...args], { ...settings, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 }),
            confirm: async subject => (await confirmationEngine.lintText(subject.bytes.toString('utf8'), { filePath: subject.filename, warnIgnored: false }))[0]
          });
        }
      }
      const result = await lintRoot({ root, fileSystem, config: module.default, maxWarnings: options.maxWarnings, diagnosticsCache, nativeBackend, independentPackages, directories: options.directories });
      result.timings.initializationMs = initializationMs;
      await printLintResult(result, options, stdout, stderr);
      return result.exitCode;
    } catch (error) {
      stderr.write(JSON.stringify({ complete: false, exitCode: 2, error: error instanceof Error ? error.message : String(error) }) + '\n');
      return 2;
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) process.exitCode = await main();
