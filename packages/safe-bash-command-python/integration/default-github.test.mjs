import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openGithubFuseFileSystem, createMemoryFuseFileSystem, createMountFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts/io';
import { createPythonCommands } from '../src/index.ts';

// Run with Node --import tsx --test or bun test after building SafeFS with the
// GitHub provider. The ordinary unit suite also covers an instrumented mount
// against the package's independently pinned, published SafeFS dependency.
for (const ref of ['HEAD', 'a'.repeat(40)]) {
test(`real GitHub mount at ${ref} fetches only the pinned ancestry and requested Python blob`, async t => {
  const commit = 'a'.repeat(40), root = 'b'.repeat(40), source = 'c'.repeat(40), blob = 'd'.repeat(40);
  const program = 'answer = 42\n';
  const calls = [];
  const responses = new Map([
    [`git/commits/${commit}`, { sha: commit, tree: { sha: root } }],
    [`git/trees/${root}`, { sha: root, truncated: false, tree: [
      { path: 'src', type: 'tree', mode: '040000', sha: source },
      { path: 'huge', type: 'tree', mode: '040000', sha: 'e'.repeat(40) },
      { path: 'symlink', type: 'blob', mode: '120000', sha: 'f'.repeat(40), size: 12 },
    ] }],
    [`git/trees/${source}`, { sha: source, truncated: false, tree: [
      { path: 'answer.py', type: 'blob', mode: '100644', sha: blob, size: program.length },
    ] }],
    [`git/blobs/${blob}`, { sha: blob, size: program.length, encoding: 'base64', content: Buffer.from(program).toString('base64') }],
  ]);
  const repo = await openGithubFuseFileSystem({ owner: 'owner', repo: 'repository', ref, fetch: async (url, init) => {
    assert.equal(init.method, 'GET');
    const path = url.slice('https://api.github.com/repos/owner/repository/'.length);
    calls.push(path);
    if (path === 'commits/HEAD') {
      assert.equal(new Headers(init.headers).get('Accept'), 'application/vnd.github.sha');
      return new Response(commit);
    }
    assert.equal(new Headers(init.headers).get('Accept'), 'application/vnd.github+json');
    assert.ok(responses.has(path), 'unrelated remote fetch: ' + path);
    return Response.json(responses.get(path));
  } });
  const scratch = createMemoryFuseFileSystem();
  await mkdirFusePath(scratch, '/work');
  const fs = createMountFuseFileSystem([{ path: '/', core: scratch, readOnly: false }, { path: '/repo', core: repo, readOnly: false }]);
  t.after(async () => { await fs.destroy(); await repo.destroy(); await scratch.destroy(); });
  async function run(source) {
    let stdout = '', stderr = '';
    const result = await createPythonCommands()[1].execute({
      command: 'python3', args: ['-c', source], cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    return stdout;
  }
  const openCalls = ref === 'HEAD' ? ['commits/HEAD', `git/commits/${commit}`] : [`git/commits/${commit}`];
  assert.deepEqual(calls, openCalls);
  assert.equal(await run('print(42)'), '42\n');
  assert.deepEqual(calls, openCalls, 'print must not make any additional remote fetch');
  assert.equal(await run('import ast\nsource = open("/repo/src/answer.py").read()\nassert isinstance(ast.parse(source).body[0], ast.Assign)\nprint(source, end="")'), program);
  const readCalls = [...openCalls, `git/trees/${root}`, `git/trees/${source}`, `git/blobs/${blob}`];
  assert.deepEqual(calls, readCalls);
  assert.equal(await run('import sys\nsys.path.insert(0, "/repo/src")\nimport answer\nprint(answer.answer)'), '42\n');
  await run(`import errno
try: open('/repo/src/answer.py', 'wb')
except OSError as error: assert error.errno == errno.EROFS
else: raise AssertionError('remote write succeeded')
with open('/work/scratch', 'w') as file: file.write('scratch')`);
  assert.deepEqual(calls, readCalls, 'cached imports and refused writes need no additional remote fetch');
});
}
