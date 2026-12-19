import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const terminator of [";;", ";&", ";;&"]) {
  for (const hit of [false, true]) {
    test(`case ${terminator} bounds promises for ${hit ? "a late hit" : "all misses"}`, async context => {
      const counts: number[] = [];
      for (const size of [20, 500]) {
        const { shell } = setup();
        const patterns = Array.from({ length: size }, (_, index) => `item${index}`).join("|");
        let promises = 0;
        const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
        try {
          hook.enable();
          const result = await shell.exec(`count=0; for ((i=0;i<3;i++)); do case ${hit ? `item${size - 1}` : "absent"} in ${patterns}) ((count+=1)) ${terminator} *) ((count+=10));; esac; done; say "$count"`);
          hook.disable();
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${hit ? terminator === ";;" ? 3 : 33 : 30}\n`);
          counts.push(promises);
        } finally { hook.disable(); await shell.dispose(); }
      }
      context.diagnostic(`20 and 500 alternatives: ${counts.join(", ")} promises`);
      assert.ok(counts[1]! < counts[0]! + 1024, `per-alternative promises: ${counts.join(", ")}`);
    });
  }
}

for (const terminator of [";&", ";;&"]) {
  test(`case ${terminator} expands a matching arithmetic pattern once`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`count=0; case 1 in "$((count+=1))") say "$count" ${terminator} 1) say "$count";; esac`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1\n1\n");
  });
  for (const pattern of ['"${value:=hit}"', '${value:=hit}']) {
    test(`case ${terminator} preserves expansion and status after matching ${pattern}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`
        count=0
        case hit in
          absent|${pattern}|"\${skipped:=wrong}")
            say "first:$value"; unset value; status 7 ${terminator}
          "$((count+=1))") say "next:$?:$count"; status 9;;&
          hit) say "last:$?:$count:\${value-unset}:\${skipped-unset}"; status 11;;
        esac
      `);
      assert.equal(result.exitCode, 11, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, terminator === ";&"
        ? "first:hit\nnext:7:0\nlast:9:0:unset:unset\n"
        : "first:hit\nlast:7:1:unset:unset\n");
    });
  }
  test(`case ${terminator} retains the last status when later patterns miss`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`case hit in hit) status 7 ${terminator} absent) status 9;;& missed) status 11;; esac`);
    assert.equal(result.exitCode, terminator === ";&" ? 9 : 7, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
  });
}
