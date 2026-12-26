import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const reference = JSON.parse(readFileSync(new URL("../tests/fixtures/background-chld.json", import.meta.url), "utf8"));

for (const { name, script, exitCode, stdout, stderr } of reference.cases) {
  test(`public Rust-WASM CHLD: ${name}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/workspace", limits: { maxOutputBytes: 65536 } });
    try {
      const out = await shell.exec(script, { signal: AbortSignal.timeout(4000) });
      assert.deepEqual({ exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }, { exitCode, stdout, stderr });
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("public Rust-WASM CHLD preserves wait status and defers nested notifications", { skip: !WebAssembly.Suspending }, async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    const out = await shell.exec(`n=0; active=0; trap 'test "$active" = 0 || printf recursive; active=1; n=$((n+1)); wait "$b"; active=0; false' CHLD; (sleep 0.01; exit 3) & a=$!; (sleep 0.02; exit 7) & b=$!; wait "$a"; printf '%s:' "$?"; wait "$b"; printf '%s:%s' "$?" "$n"`, { signal: AbortSignal.timeout(4000) });
    assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "3:7:2", ""]);
  } finally {
    await shell.dispose();
  }
});

for (const [setup, fd] of [["", "0"], ["exec 3<&0;", "3"]]) {
  test(`public Rust-WASM CHLD preserves isolation and shared fd${fd} input`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      const out = await shell.exec(`mkdir /parent; cd /parent; v=parent; n=0; trap 'n=$((n+1))' CHLD; { ${setup} { read -r first; printf '%s;' "$first"; v=child; cd /; touch /shared; } <&${fd} & wait $!; read -r second; printf '%s:%s:%s:%s' "$second" "$v" "$PWD" "$n"; test -e /shared; } <<< $'one\\ntwo'`, { signal: AbortSignal.timeout(4000) });
      assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "one;two:parent:/parent:1", ""]);
    } finally {
      await shell.dispose();
    }
  });
}
