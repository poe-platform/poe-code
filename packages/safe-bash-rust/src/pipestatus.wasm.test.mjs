import assert from 'node:assert/strict';
import test from 'node:test';
import { RustWasmBash } from './index.js';

// Recorded shell results; construction and environment seeding are outside exec.
test('PIPESTATUS preserves pipeline order and protected bindings with unrelated variables', async () => {
  const env = {};
  for (let i = 0; i < 5000; i++) {
    env[`AUDIT_UNUSED_${i}`] = 'before';
    env[`Z_UNUSED_${i}`] = 'after';
  }
  const shell = new RustWasmBash({env, forceNative: true});
  try {
    for (const [script, stdout] of [
      ['false | true | false; printf "%s:%s\\n" "${PIPESTATUS[*]}" "${#PIPESTATUS[@]}"; true; printf "%s:%s\\n" "${PIPESTATUS[*]}" "${#PIPESTATUS[@]}"', '1 0 1:3\n0:1\n'],
      ['set -o pipefail; false | true; printf "%s:%s\\n" "$?" "${PIPESTATUS[*]}"', '1:1 0\n'],
      ['PIPESTATUS=keep; false | true; printf "%s\\n" "${PIPESTATUS[*]}"', 'keep\n'],
      ['f() { local PIPESTATUS; false | true; printf "<%s>\\n" "${PIPESTATUS-unset}"; }; f', '<>\n'],
      ['readonly PIPESTATUS; false | true; printf "%s\\n" "${PIPESTATUS-unset}"', 'unset\n'],
      ['export PIPESTATUS=keep; false | true; printf "%s\\n" "${PIPESTATUS[*]}"', 'keep\n'],
      ['i=0; while [ $i -lt 10 ]; do i=$((i+1)); done; printf "%s:%s:%s\\n" "$i" "$AUDIT_UNUSED_0" "$Z_UNUSED_4999"', '10:before:after\n'],
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, script);
      assert.equal(result.stderr, '', script);
      assert.equal(result.stdout, stdout, script);
    }
  } finally { await shell.dispose(); }
});
