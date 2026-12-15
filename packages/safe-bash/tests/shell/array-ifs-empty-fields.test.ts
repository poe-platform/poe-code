import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";

for (const [values, word, expected] of [
  ['"" ""', '$@${v}', []],
  ['"" ""', '$*${v}', []],
  ['"" ""', '${@:1}${v}', []],
  ['"" ""', '${a[@]}${v}', []],
  ['"" ""', '${a[*]}${v}', []],
  ['"" ""', '${missing:-$@}${v}', []],
  ['"" ""', '${missing:-$*}${v}', [""]],
  ['"" ""', '${@:-x}${v}', []],
  ['"" ""', '${v}', [""]],
  ['"" ""', '$scalar${v}', [""]],
  ['""', '$@${v}', [""]],
  ['', '$@${v}', [""]],
  ['"" "" ""', '$@${v}', []],
  ['" " ""', '$@${v}', []],
  ['" :"', '$@', []],
  ['": :"', '$@', ["", ""]],
  ['":" ""', '$@${v}', ["", ""]],
  ['"" ":"', '$@${v}', [""]],
  ['a ""', '$@${v}', ["a"]],
  ['"" ""', '$@${v}${v}', [""]],
  ['"" ""', '$@""${v}', [""]],
  ['"" ""', '"$@"${v}', ["", ""]],
  ['"" ""', '$@:${v}', [":"]],
  ['"" ""', '${v}$@', [""]],
] as const) {
  for (const ifs of ['" :"', "$' :\\xff'"]) {
    test(`list whitespace before delimiters: ${values}; ${word}; IFS=${ifs}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const source = `IFS=${ifs}; v=:; scalar=' '; set -- ${values}; a=("$@"); set -- ${word}; args "$@"`;
      const result = await shell.exec(`for iteration in 1 2; do ${source}; done`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify(expected).repeat(2));
    });
  }
}

for (const separator of ["@", "*"]) {
  for (const ifs of ["|", ":"]) {
    test(`array ${separator} preserves leading and middle empty fields with IFS=${ifs}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`a=("" head "" tail ""); IFS='${ifs}'; args \${a[${separator}]}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, '["","head","","tail"]');
      assert.equal(result.stderr, "");
    });
  }
  for (const [values, expected] of [
    ['"" tail ""', ["", "tail"]],
    ['head "" tail', ["head", "", "tail"]],
    ['"" "" ""', ["", ""]],
    ['"head|" "|tail"', ["head", "", "", "tail"]],
    ['" head " " tail "', ["head", "tail"]],
  ] as const) {
    test(`array ${separator} preserves aggregate non-whitespace IFS fields: ${values}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`a=(${values}); IFS='| '; args \${a[${separator}]}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, JSON.stringify(expected));
      assert.equal(result.stderr, "");
    });
  }
  test(`array ${separator} still elides empty fields with whitespace IFS`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    assert.equal((await shell.exec(`a=("" tail ""); IFS=' '; args \${a[${separator}]}`)).stdout, '["tail"]');
  });
}

test("quoted array members preserve every empty element", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  assert.equal((await shell.exec('a=("" tail ""); IFS="|"; args "${a[@]}"')).stdout, '["","tail",""]');
  assert.equal((await shell.exec('a=("" tail ""); IFS="|"; args "${a[*]}"')).stdout, '["|tail|"]');
});

for (const command of ["sh", "bash"]) {
  test(`${command} script preserves empty array fields and raw bytes`, async context => {
    const { fs, shell, commands } = setup();
    for (const definition of basicCommands()) commands.register(definition);
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/case.sh", new TextEncoder().encode(`a=("" $'\\xff' ""); IFS='|'; f(){ printf '%s:' "$#"; printf '<%s>' "$@"; }; f \${a[@]}; f \${a[*]}`));
    const result = await shell.exec(`${command} /case.sh`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.from([50, 58, 60, 62, 60, 255, 62, 50, 58, 60, 62, 60, 255, 62]));
  });
}

// GNU Bash 5.2.21, LC_ALL=C: recorded output, without a native test dependency.
test("array default expansion preserves the empty middle argument", async context => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const definition of basicCommands()) commands.register(definition);
  context.after(() => shell.dispose());
  const result = await shell.exec("a=(a '' b); IFS=:; printf '<%s>\\n' ${a[@]-fallback}");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "<a>\n<>\n<b>\n");
});

for (const selector of ["@", "*"]) {
  for (const operator of ["-", ":-", "=", ":=", "?", ":?"]) {
    for (const [ifs, expected] of [
      [":", ["4", "", "a", "", "b"]],
      [" ", ["2", "a", "b"]],
    ] as const) {
      test(`array default ${selector}${operator} retains field count and state with IFS=${JSON.stringify(ifs)}`, async context => {
        const { shell } = setup();
        context.after(() => shell.dispose());
        const result = await shell.exec(`a=('' a '' b ''); IFS='${ifs}'; set -- \${a[${selector}]${operator}fallback}; args "$#" "$@"; args "\${a[@]}" "$IFS"`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify(expected) + JSON.stringify(["", "a", "", "b", "", ifs]));
      });
    }
  }
}
