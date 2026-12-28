import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// GNU Bash 5.2/5.3: only quoted star @k joins raw key/value fields with IFS.
const arrays = [
  {
    source: 'a=(one "" "two words")',
    fields: ["0", "one", "1", "", "2", "two words"],
    upper: '0 "one" 1 "" 2 "two words"',
    joined: ["0 one 1  2 two words", "0 one 1  2 two words", "0:one:1::2:two words", "0one12two words", "0éoneé1éé2étwo words"],
  },
  {
    source: 'a=([2]="two words" [7]="")',
    fields: ["2", "two words", "7", ""],
    upper: '2 "two words" 7 ""',
    joined: ["2 two words 7 ", "2 two words 7 ", "2:two words:7:", "2two words7", "2étwo wordsé7é"],
  },
  {
    source: 'declare -A a=(["key space"]="value space")',
    fields: ["key space", "value space"],
    upper: '"key space" "value space" ',
    joined: ["key space value space", "key space value space", "key space:value space", "key spacevalue space", "key spaceévalue space"],
  },
  {
    source: 'declare -A a=(["empty key"]="")',
    fields: ["empty key", ""],
    upper: '"empty key" "" ',
    joined: ["empty key ", "empty key ", "empty key:", "empty key", "empty keyé"],
  },
];

for (const [index, ifs] of [":", "unset IFS", "IFS=:,", "IFS=", "IFS='é:'"].entries()) {
  for (const { source, fields, upper, joined } of arrays) {
    test(`array key/value transforms with ${ifs}: ${source}`, async t => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      t.after(() => shell.dispose());
      const result = await shell.exec(`${source}; ${ifs}; args "\${a[*]@k}" "\${a[@]@k}" "\${a[*]@K}" "\${a[@]@K}"`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode],
        [JSON.stringify([joined[index], ...fields, upper, upper]), "", 0]);
    });
  }

  test(`empty lowercase arrays and scalar quoting with ${ifs}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`a=(); declare -A b=(); value='two words'; empty=; ${ifs}; args "\${a[@]@k}" "\${a[*]@k}" "\${b[@]@k}" "\${b[*]@k}" "\${value@k}" "\${value@K}" "\${empty@k}" "\${empty@K}"`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode],
      [JSON.stringify(["", "", "'two words'", "'two words'", "''", "''"]), "", 0]);
  });
}
