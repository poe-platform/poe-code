import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const reference = JSON.parse(readFileSync(new URL("../tests/fixtures/disown-wait.json", import.meta.url), "utf8"));
for (const entry of reference.cases) {
  test(`public Rust-WASM: ${entry.name}`, {skip: !WebAssembly.Suspending}, async () => {
    const shell = await createRustWasmBash({forceNative: true, cwd: "/workspace", limits: {maxOutputBytes: 65536}});
    try {
      // A signal enables host timers; a virtual clock cannot prove a live child.
      const out = await shell.exec(entry.script, {signal: AbortSignal.timeout(4000)});
      assert.deepEqual([out.exitCode, out.stdout, out.stderr], [entry.exitCode, entry.stdout, entry.stderr]);
      assert.equal((await shell.exec("jobs")).stdout, "");
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}

for (const operand of ['"$p"', "%1", "", "-a", "-r", '-h "$p"']) {
  test(`public Rust-WASM disown ${operand} preserves lifecycle and isolated state`, {skip: !WebAssembly.Suspending}, async () => {
    const shell = await createRustWasmBash({forceNative: true, cwd: "/workspace"});
    const nohup = operand.startsWith("-h");
    try {
      const out = await shell.exec(`
        v=parent
        { touch ready; while [ ! -e release ]; do :; done; v=child; cd /; printf child; exit 7; } & p=$!
        while [ ! -e ready ]; do :; done
        disown ${operand}; printf 'disown:%s;' "$?"
        jobs -p > listed; read -r listed < listed
        [ "$listed" = "$p" ]; printf 'listed:%s;' "$?"
        ${nohup ? "touch release" : ""}
        wait "$p"; printf 'wait:%s;' "$?"
        wait "$p"; printf 'again:%s;' "$?"
        printf '%s:%s;' "$v" "$PWD"
        touch release
      `, {signal: AbortSignal.timeout(4000)});
      assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, nohup
        ? "disown:0;listed:0;childwait:7;again:7;parent:/workspace;"
        : "disown:0;listed:1;wait:0;again:0;parent:/workspace;child", ""]);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}
