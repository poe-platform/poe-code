import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { ShellSessionState } from "../../src/index.js";
import { setup } from "./helpers.js";

test("retained session snapshots release the scripts surrounding function definitions", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    const snapshots = [];
    async function batch(length, copy) {
      for (let id = 0; id < 24; id++) {
        const { shell } = setup();
        try {
          const marker = "measurement_record_" + id;
          const body = [
            "say " + marker,
            'say "' + marker + '"',
            'say "$(say ' + marker + ')"',
            'say {"' + marker + '",unused}',
            "pass",
            'values=([2]="' + marker + '"); say "\${values[2]}"',
          ][id % 6];
          const definition = "f(){ " + body + "; }";
          const source = id % 6 === 4
            ? definition + " <<'END'; f\\n" + marker + "\\nEND\\n# "
            : definition + "; f # ";
          const result = await shell.exec(source + "a".repeat(length), {
            onState(state) { snapshots.push(copy ? { ...state } : state); },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, marker + (id % 6 === 3 ? " unused" : "") + "\\n");
        } finally { await shell.dispose(); }
      }
      await new Promise(resolve => setImmediate(resolve));
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    for (const copy of [true, false]) {
      snapshots.length = 0;
      const before = await batch(32, copy);
      const after = await batch(1024 * 1024, copy);
      // Keep the snapshots alive through the measurement, including all visible values.
      assert.equal(snapshots.length, 48);
      assert.ok(JSON.stringify(snapshots).includes("measurement_record_23"));
      const retained = after - before;
      assert.ok(retained < 3 * 1024 * 1024, "copy=" + copy + " retained " + retained + " bytes");
      const { shell } = setup();
      try {
        const result = await shell.exec("f", { state: snapshots.at(-1) });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "measurement_record_23\\n");
      } finally { await shell.dispose(); }
    }
  `], { stdio: "pipe" });
});

test("cached session functions preserve syntax and source metadata after disposal", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/lib");
  await writeFuseFile(fs, "/lib/definitions", new TextEncoder().encode([
    "# leading source lines",
    "",
    "retained() {",
    '  say "${BASH_SOURCE[0]}:$LINENO"',
    '  values=([2]="retained element"); say "${values[2]}"',
    '  say {"quoted word",plain} "$(say substitution)" $((7 + 8))',
    "  pass <<'END'",
    "literal $payload",
    "END",
    "}",
  ].join("\n")));
  let snapshot: ShellSessionState | undefined;
  const control = await shell.exec("source /lib/definitions; retained", {
    onState(state) { snapshot = state; },
  });
  assert.equal(control.exitCode, 0, control.stderr);
  assert.equal(control.stderr, "");
  assert.equal(control.stdout, "/lib/definitions:4\nretained element\nquoted word plain substitution 15\nliteral $payload\n");
  assert.ok(snapshot);
  assert.deepEqual(snapshot.functionSources?.retained, {
    sourceName: "/lib/definitions", sourceFile: "/lib/definitions", byteLocale: false,
  });
  await shell.dispose();
  const { shell: restored } = setup();
  context.after(() => restored.dispose());
  for (let call = 0; call < 2; call++) {
    const result = await restored.exec("retained", { state: snapshot });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, control.stdout);
  }
});
