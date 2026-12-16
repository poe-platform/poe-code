import assert from 'node:assert/strict';
import { Shell } from '@poe-platform/safe-bash';
import { ghCommands, createGitHubBackend } from '@poe-platform/safe-bash/commands/gh';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/core';

const requests = [];
const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs, cwd: '/', env: {} }).use(ghCommands({
  backend: createGitHubBackend({ defaultToken: "offline-sentinel" }),
  limits: { maxHttpRequests: 4, maxHttpBytes: 65536, maxOutputBytes: 65536, maxItems: 10 },
  http: async request => {
    requests.push(request);
    assert.equal(request.headers.authorization, undefined);
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.github.com');
    if (url.pathname === '/repos/owner/repo/actions/secrets/TEST_VALUE') {
      assert.equal(request.method, 'PUT');
      const body = JSON.parse(new TextDecoder().decode(request.body));
      assert.equal(body.key_id, 'fixture-key');
      assert.equal(Buffer.from(body.encrypted_value, 'base64').length, 63);
      assert.ok(!new TextDecoder().decode(request.body).includes('synthetic-value'));
      return { status: 204, headers: {}, body: new Uint8Array() };
    }
    assert.equal(request.method, 'GET');
    const data = url.pathname === '/search/code' ? { items: [{ path: 'src/live.ts' }] }
      : url.pathname === '/repos/owner/repo' ? { name: 'repo', full_name: 'owner/repo', default_branch: 'remote-branch' }
      : url.pathname === '/repos/owner/repo/pulls/7' ? { number: 7, title: 'Remote PR', state: 'open' }
      : url.pathname === '/repos/owner/repo/actions/secrets/public-key' ? { key_id: 'fixture-key', key: Buffer.from('8f40c5adb68f25624ae5b214ea767a6ec94d829d3d7b5e1ad1ba6f3e2138285f', 'hex').toString('base64') }
      : undefined;
    assert.ok(data, request.url);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
  },
}));
try {
  for (const [command, expected, calls = 1] of [
    ['gh repo view owner/repo --json defaultBranchRef --jq .defaultBranchRef.name', 'remote-branch\n'],
    ['gh search code needle --repo owner/repo --json path --jq .[].path', 'src/live.ts\n'],
    ['gh pr view 7 --repo owner/repo --json number --jq .number', '7\n'],
    ['gh repo view owner/$(gh repo view owner/repo --json name --jq .name) --json defaultBranchRef --jq .defaultBranchRef.name', 'remote-branch\n', 2],
  ]) {
    const before = requests.length;
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(requests.length, before + calls, 'Every remote command must call HTTP, including substitutions');
  }
  const beforeEncryption = requests.length;
  const encrypted = await shell.exec('gh secret set TEST_VALUE -R owner/repo -b synthetic-value');
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  assert.equal(requests.length, beforeEncryption + 2);
  const beforeApi = requests.length;
  for (let i = 0; i < 2; i++) {
    const cached = await shell.exec('gh api repos/owner/repo -p cors --preview squirrel-girl --cache 1h');
    assert.equal(cached.exitCode, 0, cached.stderr);
    assert.equal(JSON.parse(cached.stdout).name, 'repo');
    assert.equal(cached.stderr, '');
  }
  assert.equal(requests.length, beforeApi + 1, 'Repeated API requests reuse the cached response');
  assert.equal(requests.at(-1).headers.accept, 'application/vnd.github.cors-preview+json, application/vnd.github.squirrel-girl-preview');
  const verbose = await shell.exec('gh api repos/owner/repo --verbose');
  assert.equal(verbose.exitCode, 0, verbose.stderr);
  assert.equal(verbose.stderr, '');
  for (const expected of ['> GET /repos/owner/repo', '< HTTP/2.0 200', '"name":"repo"']) {
    assert.ok(verbose.stdout.includes(expected), verbose.stdout);
  }
  assert.equal(requests.length, beforeApi + 2);
  const conflict = await shell.exec('gh api repos/owner/repo --verbose --silent');
  assert.equal(conflict.exitCode, 1);
  assert.equal(conflict.stdout, '');
  assert.ok(conflict.stderr.includes('only one'), conflict.stderr);
  assert.equal(requests.length, beforeApi + 2, 'Conflicting output options fail before HTTP');
  const before = requests.length;
  const denied = await shell.exec('gh auth token');
  assert.equal(denied.exitCode, 1);
  assert.equal(requests.length, before);
} finally {
  await shell.dispose();
  await fs.destroy();
}
