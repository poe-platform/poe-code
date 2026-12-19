import assert from "node:assert/strict";
import test from "node:test";
import { LocalVariables } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const { name, origin, callback } of [
  { name: "cleared array", origin: "", callback: false },
  { name: "preserved array", origin: "-O 1", callback: false },
  { name: "callback batches", origin: "", callback: true },
]) {
  test(`mapfile bounds saved-local traversals across ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const iterator = LocalVariables.prototype[Symbol.iterator];
    let traversals = 0;
    LocalVariables.prototype[Symbol.iterator] = function (this: LocalVariables) {
      if (this.has("v0") && this.has("rows")) traversals++;
      return iterator.call(this);
    };
    const counts: number[] = [];
    try {
      for (const lines of callback ? [4, 128] : [1, 128]) {
        traversals = 0;
        const names = Array.from({ length: 32 }, (_, index) => `v${index}`).join(" ");
        const options = callback ? `-c ${lines / 2} -C 'local late=hidden; cb'` : "";
        const result = await shell.exec(`rows=(outer); late=outer;
          cb() { local -a rows=(shadow); mapfile -t rows <<< nested; args "\${rows[@]}"; };
          f() { local ${names}; local -a rows=(seed); mapfile -t ${origin} ${options} rows; args "\${#rows[@]}" "\${rows[0]}"; };
          f; args "\${rows[@]}" "$late"`, { stdin: "abc\n".repeat(lines) });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, (callback ? '["nested"]["nested"]' : "")
          + JSON.stringify([String(lines + (origin ? 1 : 0)), origin ? "seed" : "abc"]) + '["outer","outer"]');
        counts.push(traversals);
      }
    } finally { LocalVariables.prototype[Symbol.iterator] = iterator; }
    assert.ok(counts[0]! > 0, "instrumentation must observe the local frame");
    assert.equal(counts[1], counts[0], "more records must not cause more saved-local traversals");
  });
}
