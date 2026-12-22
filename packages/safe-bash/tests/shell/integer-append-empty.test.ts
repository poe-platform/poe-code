import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const prefix of ["", "declare "]) {
  for (const [delta, expected] of [["", "40"], ["0", "40"], ["2", "42"], ["1+2", "43"]] as const) {
    test(`integer append evaluates ${JSON.stringify(delta)} with ${prefix || "assignment"}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(`declare -i total=40; delta='${delta}'; ${prefix}total+="$delta"; say "total $total"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `total ${expected}\n`);
    });
  }

  for (const [source, expected] of [
    [`declare -i total=40; ${prefix}total+=; say "$total"`, "40\n"],
    [`declare -i total; delta=; ${prefix}total+="$delta"; say "$total"`, "0\n"],
    [`declare -i total=40; ${prefix}total+="\${missing-}"; say "$total"`, "40\n"],
    [`base=40; total='base++ + 2'; declare -i total; delta=; ${prefix}total+="$delta"; say "$total:$base"`, "42:41\n"],
    [`total=word; delta=; ${prefix}total+="$delta"; ${prefix}total+=2; say "$total"`, "word2\n"],
  ] as const) {
    test(`empty scalar append preserves value semantics: ${source}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    });
  }
}

for (const declaration of ["typeset", "local"]) {
  test(`${declaration} integer append accepts an empty expansion`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`f() { ${declaration} -i total=40; delta=; ${declaration} total+="$delta"; say "$total"; }; f`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "40\n");
  });
}
