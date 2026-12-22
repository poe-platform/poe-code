import assert from 'node:assert/strict';
import test from 'node:test';
import { RustWasmBash } from './index.js';
import { Shell, agentCommands } from '@poe-platform/safe-bash';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';

for (const direction of ['JavaScript to Rust', 'Rust to JavaScript', 'Rust to Rust']) {
  test(`session transfer preserves unset default variables: ${direction}`, async () => {
    const js = new Shell({fs: createMemoryFuseFileSystem(), cwd: '/'}).use(agentCommands());
    const rust = new RustWasmBash({cwd: '/'});
    try {
      const from = direction.startsWith('JavaScript') ? js : rust;
      const to = direction.endsWith('JavaScript') ? js : rust;
      const session = from.createSession();
      const unset = await session.exec('unset IFS OPTERR PS4 HOSTNAME OPTIND');
      assert.equal(unset.exitCode, 0, unset.stderr);
      const snapshot = JSON.parse(JSON.stringify(session.state));
      const restored = to.createSession(snapshot);
      const result = await restored.exec('printf "%s|%s|%s|%s|%s\\n" "${IFS-unset}" "${OPTERR-unset}" "${PS4-unset}" "${HOSTNAME-unset}" "${OPTIND-unset}"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, 'unset|unset|unset|unset|unset\n');
    } finally {await js.dispose(); await rust.dispose();}
  });
}
