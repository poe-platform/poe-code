import assert from "node:assert/strict";
import test from "node:test";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const size of [16, 128]) {
  test(`literal here-string reads do not revisit ${size} unrelated variables`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const session = shell.createSession();
    const setupResult = await session.exec(Array.from({ length: size }, (_, i) => `item${i}=v${i}`).join(";") + "; IFS=:");
    assert.equal(setupResult.exitCode, 0, setupResult.stderr);
    let visits = 0;
    const entries = Object.entries;
    Object.entries = (object: object) => {
      const result = entries(object);
      visits += result.filter(([name]) => name.startsWith("item")).length;
      return result;
    };
    try {
      const result = await session.exec('for i in {1..12}; do IFS= read -r line <<< " row text " || exit 1; done');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    } finally {
      Object.entries = entries;
    }
    assert.ok(visits <= size, `expected at most one session scan, got ${visits} variable visits`);
    const result = await session.exec(`say "[$line]|$IFS|$item0|$item${size - 1}"`);
    assert.equal(result.stdout, `[ row text ]|:|v0|v${size - 1}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [input, expected] of [
  ['" row text "', " row text "],
  ["' row text '", " row text "],
  ["row", "row"],
  ['""', ""],
  ['"~"', "~"],
  [String.raw`$' row\ttext '`, " row\ttext "],
] as const) {
  test(`literal here-string preserves content and unset IFS: ${input}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`unset IFS; IFS= read -r line <<<${input}; say "[$line]|\${IFS-unset}"`);
    assert.equal(result.stdout, `[${expected}]|unset\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [name, source, expected] of [
  ["tilde reads original HOME", 'HOME=/outer; HOME=/inner read -r line <<<~; say "$line:$HOME"', "/outer:/outer\n"],
  ["parameter reads original binding", 'value=outer; value=inner read -r line <<<"$value"; say "$line:$value"', "outer:outer\n"],
  ["mixed output reads original binding", 'path=outer; path=inner read -r line <<<"literal" >"$path"; [[ -f outer && ! -e inner ]] || exit 1; say "$line:$path"', "literal:outer\n"],
  ["mixed output assignment persists", 'unset path; path=inner read -r line <<<"literal" >"${path:=outer}"; [[ -f outer ]] || exit 1; say "$line:$path"', "literal:outer\n"],
  ["dynamic input assignment persists", 'unset value; value=inner read -r line <<<"${value:=outer}"; say "$line:$value"', "outer:outer\n"],
  ["named descriptor assignment persists", 'fd=old; fd=inner : {fd}<<<"literal"; read -r line <&"$fd"; : {fd}<&-; say "$line"', "literal\n"],
] as const) {
  test(`here-string assignment boundary: ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("literal here-string expansion failure restores temporary IFS", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("IFS=:")).exitCode, 0);
  await assert.rejects(session.exec(`IFS= read -r line <<<"${"x".repeat(4096)}"`, { limits: { maxExpansionBytes: 4096 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  const result = await session.exec('say "$IFS"; IFS= read -r line <<<" next "; say "[$line]:$IFS"');
  assert.equal(result.stdout, ":\n[ next ]::\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("mixed redirect failure restores temporary IFS after expansion effects", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('IFS=:; unset path; IFS= read -r line <<<"literal" >"${path:=/missing/out}"; status=$?; say "$status:$IFS:$path"');
  assert.equal(result.stdout, "1:::/missing/out\n");
  assert.match(result.stderr, /No such file or directory/u);
  assert.equal(result.exitCode, 0);
});
