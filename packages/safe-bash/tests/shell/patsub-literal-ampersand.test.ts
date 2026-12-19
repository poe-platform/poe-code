import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { setup } from "./helpers.js";

for (const array of [false, true]) test(`disabled patsub_replacement keeps literal ampersands fast: ${array ? "array" : "scalar"}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const counts: number[][] = [];
  for (const length of [1024, 65536]) {
    const tail = "b".repeat(length);
    const measured: number[] = [];
    for (const replacement of array ? ["'&'", "&"] : ["'&'", "&", "$replacement"]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        const expansion = `\${${array ? "x[@]" : "x"}/a/${replacement}}`;
        const source = `shopt -u patsub_replacement; replacement='&'; x=${array ? `('a${tail}')` : `'a${tail}'`}; for i in 1 2 3; do v=${array ? `("${expansion}")` : expansion}; done; args "\${${array ? "v[@]" : "v"}}"`;
        hook.enable();
        const result = await shell.exec(source);
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify([`&${tail}`]));
        measured.push(promises);
      } finally { hook.disable(); }
    }
    counts.push(measured);
  }
  context.diagnostic(`promise counts [quoted, unquoted, expanded]: ${JSON.stringify(counts)}`);
  for (const measured of counts) {
    for (const count of measured.slice(1)) {
      assert.ok(count <= measured[0]! + 128, `literal ampersands should cost like quoted replacements: ${measured}`);
    }
  }
  for (let index = 0; !array && index < counts[0]!.length; index++) {
    assert.ok(counts[1]![index]! <= counts[0]![index]! + 128, `promise work must not grow with the unmatched tail: ${JSON.stringify(counts)}`);
  }
});

test("replacement ampersands follow the current option across session calls", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const init = await session.exec("x=aba; replacement='&'; escaped='\\&'");
  assert.equal(init.exitCode, 0, init.stderr);
  for (const enabled of [true, false, true, false]) {
    const option = await session.exec(`shopt -${enabled ? "s" : "u"} patsub_replacement`);
    assert.equal(option.exitCode, 0, option.stderr);
    for (const [operator, literal, interpolated, escaped] of [
      ["/", "&ba", "aba", "\\&ba"],
      ["//", "&b&", "aba", "\\&b\\&"],
      ["/#", "&ba", "aba", "\\&ba"],
      ["/%", "ab&", "aba", "ab\\&"],
    ]) {
      const result = await session.exec(`args "\${x${operator}a/&}" "\${x${operator}a/'&'}" "\${x${operator}a/\\&}" "\${x${operator}a/$replacement}" "\${x${operator}a/$escaped}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify([
        enabled ? interpolated : literal, literal, literal,
        enabled ? interpolated : literal, enabled ? literal : escaped,
      ]));
    }
  }
});
