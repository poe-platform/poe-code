import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

for (const option of ['physical', 'errtrace', 'functrace', 'extdebug']) {
  test(`session transfer preserves enabled ${option}`, async () => {
    const rust = new RustWasmBash({cwd: '/'});
    try {
      const session = rust.createSession();
      const setup = await session.exec(option === 'extdebug' ? 'shopt -s extdebug' : `set -o ${option}`);
      assert.equal(setup.exitCode, 0, setup.stderr);
      const snapshot = JSON.parse(JSON.stringify(session.state));
      assert.equal(snapshot.options[option], true);
      const restored = rust.createSession(snapshot);
      const result = await restored.exec(option === 'extdebug' ? 'shopt -q extdebug' : `test -o ${option}`);
      assert.equal(result.exitCode, 0, result.stderr);
    } finally {await rust.dispose();}
  });
}
