import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results. Replacement entries read the original
// associative map; compound += entries read preceding writes instead.
for (const [label, declaration, assignment, expected, count, other] of [
  ["existing key", "-A", "a=([key]+=suffix)", "oldsuffix", "1", ""],
  ["repeated append", "-A", "a=([key]+=one [key]+=two)", "oldtwo", "1", ""],
  ["overwrite then append", "-A", "a=([key]=new [key]+=suffix)", "oldsuffix", "1", ""],
  ["append then overwrite", "-A", "a=([key]+=suffix [key]=new)", "new", "1", ""],
  ["reordered keys", "-A", "a=([key]+=suffix [other]+=tail)", "oldsuffix", "2", "kepttail"],
  ["missing repeated key", "-A", "a=([missing]=new [missing]+=suffix [key]=${a[key]})", "old", "2", ""],
  ["compound append", "-A", "a+=([key]+=one [key]+=two)", "oldonetwo", "2", "kept"],
  ["integer replacement", "-Ai", "a=([key]+=1 [key]+=2)", "12", "1", ""],
  ["integer original lookup", "-Ai", "a=([key]=1 [key]+=a[key])", "20", "1", ""],
  ["integer compound append", "-Ai", "a+=([key]+=1 [key]+=2)", "13", "2", "20"],
] as const) {
  test(`associative per-key compound append: ${label}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const session = shell.createSession();
    t.after(() => session.dispose());
    const integer = declaration === "-Ai";
    const result = await session.exec(`declare ${declaration} a=([other]=${integer ? "20" : "kept"} [key]=${integer ? "10" : "old"}); ${assignment}; say "\${a[key]}"`);
    assert.equal(result.stdout, `${expected}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const state = await session.exec('args "${a[key]}" "${#a[@]}" "${a[other]}" "${a[missing]}"');
    assert.equal(state.stdout, JSON.stringify([expected, count, other, label === "missing repeated key" ? "suffix" : ""]));
    assert.equal(state.stderr, "");
    assert.equal(state.exitCode, 0);
  });
}

for (const [label, assignment, expected, count, other, dynamic] of [
  ["later value", "a+=([key]=first [second]=${a[key]})", "first", "3", "kept", ""],
  ["later key", "a+=([key]=first [${a[key]}]=value [second]=${a[first]})", "value", "4", "kept", "value"],
  ["later pair value", "a+=(key first second ${a[key]})", "first", "3", "kept", ""],
  ["later pair key", "a+=(key first ${a[key]} value second ${a[first]})", "value", "4", "kept", "value"],
  ["assignment-shaped pair key", "a+=(key first [second]=literal ${a[key]})", "", "3", "kept", ""],
  ["replacement value", "a=([key]=first [second]=${a[key]})", "old", "2", "", ""],
  ["replacement key", "a=([key]=first [${a[key]}]=value [second]=${a[key]})", "old", "3", "", ""],
  ["replacement pair value", "a=(key first second ${a[key]})", "old", "2", "", ""],
  ["replacement pair key", "a=(key first ${a[key]} value second ${a[key]})", "old", "3", "", ""],
] as const) {
  test(`associative compound expansion order: ${label}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const session = shell.createSession();
    t.after(() => session.dispose());
    const result = await session.exec(`declare -A a=([key]=old [other]=kept); ${assignment}; say "\${a[key]}" "\${a[second]}"`);
    assert.equal(result.stdout, `first ${expected}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const state = await session.exec('args "${a[key]}" "${a[second]}" "${#a[@]}" "${a[other]}" "${a[first]}" "${a[old]}" "${a["[second]=literal"]}"');
    assert.equal(state.stdout, JSON.stringify([
      "first", expected, count, other, dynamic,
      label === "replacement key" || label === "replacement pair key" ? "value" : "",
      label === "assignment-shaped pair key" ? "first" : "",
    ]));
    assert.equal(state.stderr, "");
    assert.equal(state.exitCode, 0);
  });
}
