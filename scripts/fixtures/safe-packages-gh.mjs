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
    assert.equal(request.method, 'GET');
    const data = url.pathname === '/search/code' ? { items: [{ path: 'src/live.ts' }] }
      : url.pathname === '/repos/owner/repo' ? { name: 'repo', full_name: 'owner/repo', default_branch: 'remote-branch' }
      : url.pathname === '/repos/owner/repo/pulls/7' ? { number: 7, title: 'Remote PR', state: 'open' }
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
  const before = requests.length;
  const denied = await shell.exec('gh auth token');
  assert.equal(denied.exitCode, 1);
  assert.equal(requests.length, before);
} finally {
  await shell.dispose();
  await fs.destroy();
}
