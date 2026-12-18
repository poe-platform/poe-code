import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

// Fixed synthetic OpenSSH key; no host key generation or credential access.
const key = `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQAAAJhj9MnVY/TJ
1QAAAAtzc2gtZWQyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQ
AAAEDE8qUZbd+l3PSotPkE2F+Q8poqkVf7xkyxlHW9sJjj8cBCdDXmL45/UySXCdcGS2UT
5JUbDTVpyFSWZciptp01AAAAEmFsaWNlQGV4YW1wbGUudGVzdAECAw==
-----END OPENSSH PRIVATE KEY-----
`;

test('the bundled Git command signs and verifies tags with scoped virtual keys', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands());
  try {
    for (const command of ['git init', 'git commit --allow-empty -m base', 'git config gpg.format ssh']) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    await writeFuseFile(fs, '/repo/key', new TextEncoder().encode(key));
    for (const command of [
      'git tag -s -u key -m message explicit',
      'git verify-tag explicit',
      'git config user.signingkey key',
      'git config tag.gpgSign true',
      'git tag -m message configured',
      'git verify-tag configured',
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
    }
    assert.equal((await shell.exec('git tag')).stdout, 'configured\nexplicit\n');
  } finally {
    await shell.dispose();
  }
});
