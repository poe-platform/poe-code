import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { runtimeSetup } from "./getopts/runtime/helpers.js";

test("getopts EOF exposes the function's outer OPTARG file target", async t => {
  const { shell, fs } = runtimeSetup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  const result = await shell.exec('echo pending >batch.state; echo original >fallback.state; OPTARG=batch.state; f(){ while getopts b: flag; do :; done; echo done >"${OPTARG:-fallback.state}"; }; OPTARG=temporary f -b item; echo "$(<batch.state) $(<fallback.state)"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "done original\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/batch.state")), "done\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/fallback.state")), "original\n");
});

// Recorded GNU Bash behavior; no native shell runs in these tests.
for (const [name, source, stdout] of [
  ["writes after EOF reach the outer binding", 'OPTARG=outer; f(){ while getopts b: flag; do :; done; echo "${OPTARG-unset}"; OPTARG=changed; }; OPTARG=temp f -b item; echo "$OPTARG"', "outer\nchanged\n"],
  ["successful flag keeps its unset argument temporary", 'OPTARG=outer; f(){ getopts a flag -a; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "unset\nouter\n"],
  ["direct builtin prefix publishes its unset argument", 'OPTARG=outer; OPTARG=temp getopts a flag; echo "${OPTARG-unset}"', "unset\n"],
  ["direct builtin prefix inside a prefixed function", 'OPTARG=outer; f(){ OPTARG=direct getopts a flag; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "outer\nouter\n"],
  ["explicit local keeps the outer binding hidden", 'OPTARG=outer; f(){ local OPTARG=local; getopts a flag; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "unset\nouter\n"],
  ["nested prefix reveals only the enclosing value", 'OPTARG=outer; g(){ getopts a flag; echo "${OPTARG-unset}"; }; f(){ OPTARG=inner g; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "temp\ntemp\nouter\n"],
  ["unknown option removes the prefix", 'OPTARG=outer; f(){ OPTERR=0; getopts a flag -z; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "outer\nouter\n"],
  ["missing argument removes the prefix", 'OPTARG=outer; f(){ OPTERR=0; getopts a: flag -a; echo "${OPTARG-unset}"; }; OPTARG=temp f; echo "$OPTARG"', "outer\nouter\n"],
  ["outer array retains all elements", 'OPTARG=(outer tail); f(){ getopts a flag; echo "${OPTARG[*]}"; }; OPTARG=temp f; echo "${OPTARG[*]}"', "outer tail\nouter tail\n"],
] as const) {
  test(`getopts function prefix: ${name}`, async t => {
    const { shell } = runtimeSetup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
