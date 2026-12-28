import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

// Recorded GNU Bash expectations; native commands are not run in these tests.
const attributes = [
  ["i", "3+4", "7"],
  ["u", "MiXeD Words", "MIXED WORDS"],
  ["l", "MiXeD Words", "mixed words"],
] as const;

for (const [attribute, fallback, converted] of attributes) {
  for (const operator of ["=", ":="]) {
    for (const [kind, flags, reference] of [
      ["scalar", "", "v"],
      ["nameref", "", "ref"],
      ["indexed", "a", "v"],
      ["associative", "A", "v"],
    ]) {
      test(`${kind} -${attribute} default ${operator} returns the assigned value`, async t => {
        const { shell } = setup({ env: { LC_ALL: "C" } });
        t.after(() => shell.dispose());
        const result = await shell.exec(
          `declare -${flags}${attribute} v; declare -n ref=v; ` +
          `say "<\${${reference}${operator}${fallback}}>"; say "<$v>"; declare -p v`,
        );
        const binding = flags === "a" ? `([0]="${converted}")`
          : flags === "A" ? `([0]="${converted}" )` : `"${converted}"`;
        assert.equal(result.stdout, `<${converted}>\n<${converted}>\ndeclare -${flags}${attribute} v=${binding}\n`);
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
      });
    }
  }

  test(`-${attribute} default assignment preserves splitting and assignment context`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(
      `declare -${attribute} v; set -- \${v=${fallback}}; say "$#"; say "<$@>"; ` +
      `declare -a${attribute} a; out=\${a:=${fallback}}; say "<$out>|<$a>"; ` +
      `declare -A${attribute} b; set -- \${b:=${fallback}}; say "$#"; say "<$@>"`,
    );
    const count = attribute === "i" ? 1 : 2;
    assert.equal(result.stdout, `${count}\n<${converted}>\n<${converted}>|<${converted}>\n${count}\n<${converted}>\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`-${attribute} nonassigning defaults and explicit element controls`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(
      `declare -${attribute} v; say "\${v-${fallback}}"; declare -p v; ` +
      `declare -a${attribute} a; say "\${a[2]=${fallback}}" "\${a[2]}"; ` +
      `declare -A${attribute} b; say "\${b[key]:=${fallback}}" "\${b[key]}"`,
    );
    assert.equal(result.stdout, `${fallback}\ndeclare -${attribute} v\n${converted} ${converted}\n${converted} ${converted}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const flags of ["i", "ai", "Ai"]) {
  test(`-${flags} default assignment evaluates fallback and integer expression once`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(
      `declare -${flags} v; declare -n ref=v; n=0; ` +
      'say "${ref:=$(say called >> /calls; say "++n")}" "$v" "$n"; ' +
      'say "${ref:=$(say repeated >> /calls; say "++n")}" "$v" "$n"',
    );
    assert.equal(result.stdout, "1 1 1\n1 1 1\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/calls")), "called\n");
  });
}
