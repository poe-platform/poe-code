import "../../src/shell/sync-extra-evaluators.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";

// Recorded GNU Bash 5.3.20 results; reference commands are not run by the tests.
for (const [name, source, stdout, value, exported, status] of [
  ["explicit assignment", 'x=old; f(){ export x=new; }; x=temp f; echo "$x"', "old\n", "old", false, 0],
  ["previously unset", 'f(){ export x=new; }; x=temp f', "", "", false, 0],
  ["export without assignment", 'x=old; f(){ export x; }; x=temp f', "", "old", false, 0],
  ["ordinary assignment stays temporary", 'x=old; f(){ x=new; }; x=temp f', "", "old", false, 0],
  ["inherited export stays temporary", 'export x=old; f(){ x=new; }; x=temp f', "", "old", true, 0],
  ["nonzero return", 'x=old; f(){ export x=new; return 7; }; x=temp f', "", "old", false, 7],
  ["local redeclares the prefix", 'x=old; f(){ local x=local; export x=new; }; x=temp f', "", "old", false, 0],
  ["local export declaration", 'x=old; f(){ local -x x=new; }; x=temp f', "", "old", false, 0],
  ["nested prefixes", 'x=old; g(){ export x=new; }; f(){ x=inner g; echo "$x"; }; x=temp f', "temp\n", "old", false, 0],
  ["restores caller local", 'x=old; g(){ export x=new; }; f(){ local x=local; x=temp g; x=later; }; f', "", "old", false, 0],
  ["nested call without prefix", 'x=old; g(){ export x=new; }; f(){ g; }; x=temp f', "", "old", false, 0],
  ["separate local stays local", 'x=old; g(){ local x=local; export x=new; }; f(){ g; echo "$x"; }; x=temp f', "temp\n", "old", false, 0],
  ["subshell stays isolated", 'x=old; f(){ (export x=new); }; x=temp f', "", "old", false, 0],
  ["builtin prefix does not promote function prefix", 'x=old; f(){ x=inner export x=new; echo "$x"; }; x=temp f', "new\n", "old", false, 0],
  ["unexport after export stays temporary", 'x=old; f(){ export x=new; export -n x; }; x=temp f', "", "old", false, 0],
  ["unset removes exported prefix", 'x=old; f(){ export x=new; unset x; }; x=temp f', "", "old", false, 0],
  ["caller unset stays local", 'x=old; g(){ export x=new; }; f(){ local x=local; x=temp g; unset x; }; f', "", "old", false, 0],
  ["local after export", 'x=old; f(){ export x=new; local x=local; }; x=temp f', "", "old", false, 0],
  ["unset local removes exported prefix", 'x=old; f(){ local x=local; export x=new; unset x; }; x=temp f', "", "old", false, 0],
  ["restores inherited export", 'export x=old; f(){ export x=new; }; x=temp f', "", "old", true, 0],
  ["restores export after unexport", 'export x=old; f(){ export -n x; x=new; }; x=temp f', "", "old", true, 0],
  ["child sees function export", 'x=old; f(){ export x=new; bash -c \'echo "$x"\'; }; x=temp f', "new\n", "old", false, 0],
  ["nested child sees function export", 'x=old; g(){ export x=new; bash -c \'echo "$x"\'; }; f(){ x=inner g; bash -c \'echo "$x"\'; }; x=temp f', "new\ntemp\n", "old", false, 0],
  ["ordinary export persists", 'x=old; f(){ export x=new; }; f', "", "new", true, 0],
  ["unrelated export persists", 'x=old; f(){ export x=new; }; y=temp f', "", "new", true, 0],
  ["nested ordinary export persists", 'x=old; g(){ export x=new; }; f(){ g; }; f', "", "new", true, 0],
] as const) {
  test(`function prefix export: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source + '; result=$?; echo "$x:${x@a}"; bash -c \'echo "${x-missing}"\'; exit "$result"');
    assert.equal(result.stdout, `${stdout}${value}:${exported ? "x" : ""}\n${exported ? value : "missing"}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, status);
  });
}

for (const [declaration, body, stdout] of [
  ["declare -i x=7", "export x=2+3", "7:i:7\n\n"],
  ["x=(old tail)", "export x=new", "old:a:old tail\n\n"],
] as const) {
  test(`function prefix export retains caller attributes: ${declaration}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; f(){ ${body}; }; x=temp f; ` + 'echo "$x:${x@a}:${x[*]}"; bash -c \'echo "$x"\'');
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
