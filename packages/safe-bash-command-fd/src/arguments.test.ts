import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFdArguments } from './arguments.js';
import { formatFdPath } from './command.js';
test('fd parses combined flags, attached values, equals and operands after --', () => {
  const a=parseFdArguments(['-uuL0','-eTS','--extension=js','-tf','-d3','--and','test','--','-pattern','dir']);
  assert.equal(a.hidden,true); assert.equal(a.ignore,false); assert.equal(a.follow,true); assert.equal(a.print0,true);
  assert.deepEqual(a.extensions,['TS','js']); assert.deepEqual(a.types,['file']); assert.deepEqual(a.patterns,['-pattern','test']); assert.deepEqual(a.roots,['dir']); assert.equal(a.maxDepth,3);
});
test('fd rejects malformed flags, counts, types and empty execution before effects',()=>{
  for (const argv of [['--wat'],['-dno'],['--min-depth=-1'],['-tno'],['-x'],['--hidden=yes']]) assert.throws(()=>parseFdArguments(argv));
});
test('fd batch mode rejects multiple replacement tokens',()=>{
  assert.throws(()=>parseFdArguments(['-X','echo','{}','{/}']));
  assert.throws(()=>parseFdArguments(['-X','echo','{}{}']));
});
test('fd placeholders support paths and literal brace escapes',()=>{
  assert.equal(formatFdPath('{}|{/}|{//}|{.}|{/.}','src/file.tar.gz'),'src/file.tar.gz|file.tar.gz|src|src/file.tar|file.tar');
  assert.equal(formatFdPath('{{}} {{/}} {}','file.txt'),'{} {/} file.txt');
});
test('zero depth and disjoint depth ranges are valid empty searches',()=>{
  assert.equal(parseFdArguments(['-d0']).maxDepth,0);
  assert.equal(parseFdArguments(['--min-depth=2','-d1']).maxDepth,1);
});

test("fd parses --path-separator, -C/--base-directory, and --strip-cwd-prefix", () => {
  const a = parseFdArguments(["-C", "sub/dir", "--path-separator", "::", "--strip-cwd-prefix", "README"]);
  assert.equal(a.baseDirectory, "sub/dir");
  assert.equal(a.pathSeparator, "::");
  assert.equal(a.stripCwdPrefix, true);
  assert.deepEqual(a.patterns, ["README"]);
});

test('fd counts unrestricted flags and honors explicit controls', () => {
  for (const [argv, hidden, ignore] of [
    [['-u'], false, false], [['--unrestricted'], false, false],
    [['-uu'], true, false], [['-u', '-u'], true, false],
    [['--unrestricted', '--unrestricted'], true, false],
    [['-u', '--unrestricted'], true, false], [['--unrestricted', '-u'], true, false],
    [['-uuu'], true, false], [['-H', '-u'], true, false],
    [['-I'], false, false], [['--no-ignore'], false, false],
    [['-uu', '--no-hidden'], false, true], [['-uu', '--ignore'], false, true],
    [['-H', '-uu', '--ignore'], true, true], [['-I', '-uu', '--no-hidden'], false, false],
    [['--no-hidden', '-uu'], true, false], [['--ignore', '-u'], false, false],
    [['-u', '--ignore', '-u'], false, false],
  ] as const) {
    const a = parseFdArguments([...argv]);
    assert.deepEqual([a.hidden, a.ignore], [hidden, ignore], argv.join(' '));
  }
});

test('fd supports explicit search roots, color alias, prune and custom ignore files', () => {
  const a = parseFdArguments(['--search-path=a', '--search-path', 'b', '-cnever', '--prune', '--ignore-file', 'rules', 'needle']);
  assert.deepEqual(a.roots, ['a', 'b']);
  assert.deepEqual(a.patterns, ['needle']);
  assert.equal(a.prune, true);
  assert.deepEqual(a.ignoreFiles, ['rules']);
  for (const args of [['-c', 'invalid'], ['--search-path'], ['--ignore-file'], ['--search-path', 'a', 'needle', 'b']]) assert.throws(() => parseFdArguments(args));
});

test('zero and omitted result limits are unlimited', () => {
  for (const args of [['--max-results', '0'], ['--max-results=0']]) {
    assert.equal(parseFdArguments(args).maxResults, Infinity);
  }
  assert.equal(parseFdArguments([]).maxResults, Infinity);
  assert.equal(parseFdArguments(['--max-results', '1']).maxResults, 1);
  assert.equal(parseFdArguments(['--max-results=2']).maxResults, 2);
  assert.equal(parseFdArguments(['-1', '--max-results=0']).maxResults, Infinity);
  assert.equal(parseFdArguments(['--max-results=0', '-1']).maxResults, 1);
  for (const value of ['-1', '1.5', 'no']) assert.throws(() => parseFdArguments(['--max-results', value]));
});
