import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from "node:path";
import { installedPackage } from "./safe-bash-published.fixture.js";
import { test } from 'vitest';
import ts from 'typescript';
import { adapterStatements } from './fixtures/command-adapter-statements.js';

const commands = ['apply-patch', 'awk', 'cmp', 'column', 'csplit', 'docx', 'du', 'expr', 'factor', 'file', 'find', 'getopt', 'hexdump', 'html-to-markdown', 'iconv', 'install', 'patch', 'pptx', 'pr', 'split', 'tar', 'timeout', 'tree', 'truncate', 'tsort', 'which', 'xan'];
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const shell = json('packages/safe-bash/package.json');

for (const command of commands) {
  test(`${command} ships through a published package and public adapter`, () => {
    const name = `safe-bash-command-${command}`;
    const pkg = JSON.parse(readFileSync(path.join(installedPackage(name), 'package.json'), 'utf8'));
    assert.equal(pkg.name, '@poe-platform/' + name);
    assert.notEqual(pkg.private, true);
    assert.equal(shell.dependencies?.[name] ?? shell.devDependencies[name], `npm:${pkg.name}@${pkg.version}`);
    assert.equal(shell.poeCode.integration.privateWorkspaces[name].version, pkg.version);
    const adapter = readFileSync(new URL(`../packages/safe-bash/src/commands/${command}/index.ts`, import.meta.url), 'utf8').trim();
    assert.ok(adapter.includes(`export * from "${name}";`));
    for (const entry of readdirSync(new URL(`../packages/safe-bash/src/commands/${command}/`, import.meta.url))) {
      if (entry.endsWith('.ts')) {
        const source = readFileSync(new URL(`../packages/safe-bash/src/commands/${command}/${entry}`, import.meta.url), 'utf8').trim();
        const parsed = ts.createSourceFile(entry, source, ts.ScriptTarget.Latest, true);
        const evaluator = 'evalSync' + command.split('-').map(part => part[0]!.toUpperCase() + part.slice(1)).join('');
        assert.ok(adapterStatements(parsed, name, evaluator).every(statement => {
          if (ts.isImportDeclaration(statement)) return !statement.importClause
            && !statement.attributes && ts.isStringLiteral(statement.moduleSpecifier)
            && statement.moduleSpecifier.text === '../../portable-buffer.js';
          return ts.isExportDeclaration(statement)
            && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
            && (statement.moduleSpecifier.text === name || statement.moduleSpecifier.text.startsWith(name + '/'));
        }), `${entry} retains an implementation in the shell`);
      }
    }
  });
}

for (const command of ['cmp', 'truncate']) {
  test(`${command} legacy registrations contain no second implementation`, () => {
    const source = readFileSync(new URL(`../packages/safe-bash/src/commands/${command}.ts`, import.meta.url), 'utf8');
    const parsed = ts.createSourceFile(`${command}.ts`, source, ts.ScriptTarget.Latest, true);
    const evaluator = 'evalSync' + command[0]!.toUpperCase() + command.slice(1);
    assert.ok(adapterStatements(parsed, `safe-bash-command-${command}`, evaluator, './internal.js').every(statement => ts.isExportDeclaration(statement)
      && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text === `safe-bash-command-${command}`));
  });
}

test('adapter registration does not admit implementation, incomplete wiring or foreign evaluators', () => {
  const registration = 'import { syncCommandEvaluators } from "../internal.js"; import { evalSyncDu } from "safe-bash-command-du"; syncCommandEvaluators.evalSyncDu = evalSyncDu;';
  const remaining = (text: string) => adapterStatements(ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true), 'safe-bash-command-du', 'evalSyncDu');
  assert.equal(remaining(registration).length, 0);
  assert.equal(remaining(registration + 'function implementation() {}').length, 1);
  for (const invalid of [registration.replace('= evalSyncDu', '= () => {}'), registration.replace('safe-bash-command-du', 'foreign'), registration + registration, registration.slice(registration.indexOf(';') + 1)]) {
    assert.ok(remaining(invalid).length > 0);
  }
});

test('awk legacy modules forward to the private owner without a return dependency', () => {
  const name = 'safe-bash-command-awk';
  const pkg = JSON.parse(readFileSync(path.join(installedPackage(name), 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    assert.ok(!Object.keys(pkg[field] ?? {}).some(value => ['@poe-platform/safe-bash', 'poe-code'].includes(value)));
  }
  const directory = new URL('../packages/safe-bash/src/commands/text-programs/', import.meta.url);
  for (const entry of readdirSync(directory).filter(value => value.startsWith('awk') && value.endsWith('.ts'))) {
    const parsed = ts.createSourceFile(entry, readFileSync(new URL(entry, directory), 'utf8'), ts.ScriptTarget.Latest, true);
    assert.equal(parsed.statements.length, 1);
    const statement = parsed.statements[0]!;
    assert.ok(ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier));
    assert.equal(statement.moduleSpecifier.text, `${name}/${entry.slice(0, -3)}`);
  }
});


test('grep owns matching, file selection and aliases above an independent search leaf', () => {
  const owner = 'safe-bash-command-grep';
  const pkg = JSON.parse(readFileSync(path.join(installedPackage(owner), 'package.json'), 'utf8'));
  assert.notEqual(pkg.private, true);
  for (const entry of ['grep', 'grep-files', 'aliases', 'alias-options']) {
    const source = readFileSync(path.join(installedPackage(owner), `dist/${entry}.js`), 'utf8');
    assert.ok(ts.createSourceFile(entry + '.js', source, ts.ScriptTarget.Latest, true).statements.some(statement => ts.isFunctionDeclaration(statement) || ts.isVariableStatement(statement) || ts.isExportDeclaration(statement)), `${entry} must contain its emitted implementation`);
  }
  for (const name of ['safe-bash-search-engine', 'safe-bash-command-rg', 'safe-bash-io-engine']) {
    const manifest = JSON.parse(readFileSync(path.join(installedPackage(name), 'package.json'), 'utf8'));
    assert.ok(!manifest.devDependencies[owner], `${name} must not depend on grep`);
  }
  for (const entry of ['grep', 'grep-files']) {
    const source = readFileSync(new URL(`../packages/safe-bash/src/commands/search/${entry}.ts`, import.meta.url), 'utf8');
    assert.equal(source.trim(), `export * from "${owner}/${entry}";`);
  }
});




test('Shell retains find integration coverage', () => {
  const shellTests = readdirSync(new URL('../packages/safe-bash/tests/commands/', import.meta.url));
  assert.ok(!shellTests.includes('find-options.test.ts'));
  for (const name of ['find-printf.test.ts', 'find-time-delete.test.ts', 'find-deleted-entry.test.ts']) assert.ok(shellTests.includes(name));
});













test('pandoc owns conversion adapters and preserves private portable admission', () => {
  const name = 'safe-bash-command-pandoc';
  const pkg = JSON.parse(readFileSync(path.join(installedPackage(name), 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@poe-platform/' + name);
  assert.notEqual(pkg.private, true);
  assert.equal(shell.dependencies?.[name] ?? shell.devDependencies[name], `npm:${pkg.name}@${pkg.version}`);
  const admission = shell.poeCode.integration.privateWorkspaces[name];
  assert.equal(admission.version, pkg.version);
  assert.equal(admission.portable, true);
  assert.match(pkg.devDependencies['safe-bash-contracts'], /^npm:@poe-platform\/safe-bash-contracts@\d+\.\d+\.\d+$/);
  for (const dependencies of [pkg.dependencies, pkg.devDependencies]) {
    assert.equal(dependencies['@poe-platform/safe-bash'], undefined);
  }
  for (const entry of ['cli', 'safe-bash', 'command']) {
    const source = readFileSync(path.join(installedPackage(name), `dist/${entry}.js`), 'utf8');
    const parsed = ts.createSourceFile(`${entry}.ts`, source, ts.ScriptTarget.Latest, true);
    assert.ok(parsed.statements.some(statement => ts.isFunctionDeclaration(statement) || ts.isExportDeclaration(statement)), `${entry} must own implementation`);
  }
  const adapter = readFileSync(new URL('../packages/safe-bash/src/commands/pandoc/index.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('index.ts', adapter, ts.ScriptTarget.Latest, true);
  assert.ok(parsed.statements.every(statement => ts.isExportDeclaration(statement)
    && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
    && [name, '../../lazy-optional.js'].includes(statement.moduleSpecifier.text)));
});
