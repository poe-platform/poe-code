import assert from "node:assert/strict";
import test from "node:test";

import { agentCommands, createMemoryFuseFileSystem, Shell } from "../../src/core.js";

for (const [expression, expected] of [
  ['${FUNCNAME[0]}', 'f'],
  ['${FUNCNAME[-2]}', 'f'],
  ['${FUNCNAME[0]:-missing}', 'f'],
  ['${BASH_LINENO[0]}', '1'],
  ['${BASH_LINENO[-2]}', '1'],
  ['$BASH_LINENO', '1'],
  ['$((BASH_LINENO))', '1'],
  ['$((BASH_LINENO[0]))', '1'],
  ['$((BASH_LINENO[-2]))', '1'],
] as const) {
  test(`single caller element visits constant frames: ${expression}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    t.after(() => shell.dispose());
    let visits = 0;
    const map = Array.prototype.map;
    Array.prototype.map = new Proxy(map, {
      apply(target, receiver, args) {
        const first = receiver[0];
        if (typeof first === "object" && first !== null && "routine" in first && "line" in first) visits += receiver.length;
        return Reflect.apply(target, receiver, args);
      },
    });
    t.after(() => { Array.prototype.map = map; });
    for (const depth of [1, 40]) {
      visits = 0;
      const result = await shell.exec('f(){ if (($1)); then f "$(($1-1))"; else for ((i=0;i<10;i++)); do x=' + expression + '; done; echo "$x"; fi; }; f ' + depth);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(visits, 0, `${visits} projected frames for 10 reads at depth ${depth}`);
    }
  });
}

for (const [name, source, expected] of [
  ["scalar line at top level", 'echo "${BASH_LINENO-unset}:$((BASH_LINENO))"', "0:0\n"],
  ["scalar line without caller frames", "bash -c 'echo \"${BASH_LINENO-unset}:$((BASH_LINENO))\"'", "unset:0\n"],
  ["top level and missing elements", "echo \"${FUNCNAME[0]-unset}:${FUNCNAME[99]-unset}:${#FUNCNAME[@]}|${BASH_LINENO[0]}:${BASH_LINENO[-1]}:${BASH_LINENO[1]-unset}\"", "unset:unset:0|0:0:unset\n"],
  ["nested negative indices and main", "inner() {\n  set -u\n  echo \"${FUNCNAME[0]}:${FUNCNAME[1]}:${FUNCNAME[2]}:${FUNCNAME[-1]}:${FUNCNAME[-2]}:${FUNCNAME[-3]}\"\n  echo \"${BASH_LINENO[0]}:${BASH_LINENO[1]}:${BASH_LINENO[2]}:${BASH_LINENO[-1]}:${BASH_LINENO[-2]}:${BASH_LINENO[-3]}\"\n  echo \"${FUNCNAME[3]-unset}:${BASH_LINENO[9223372036854775807]-unset}:${#FUNCNAME[0]}:${#BASH_LINENO[0]}\"\n  [[ -v FUNCNAME[2] && -v FUNCNAME[-3] && ! -v FUNCNAME[3] && -v BASH_LINENO[2] && -v BASH_LINENO[-3] && ! -v BASH_LINENO[3] ]] && echo present\n}\nouter() { inner; }\nouter", "inner:outer:main:main:outer:inner\n8:9:0:0:9:8\nunset:unset:5:1\npresent\n"],
  ["source frames", "f() {\n  source /dev/stdin <<'SOURCE'\necho \"${FUNCNAME[0]}:${FUNCNAME[1]}:${FUNCNAME[-1]}|${BASH_LINENO[0]}:${BASH_LINENO[1]}:${BASH_LINENO[-1]}\"\nSOURCE\n}\nf", "source:f:main|2:6:0\n"],
  ["command string omits main", "bash -c 'f() { echo \"${FUNCNAME[0]}:${FUNCNAME[-1]}:${FUNCNAME[1]-unset}|${BASH_LINENO[0]}:${BASH_LINENO[-1]}:${BASH_LINENO[1]-unset}\"; }; f'", "f:f:unset|1:1:unset\n"],
  ["local shadow arrays", "unset FUNCNAME; f() { local FUNCNAME=(shadow parent); echo \"${FUNCNAME[0]}:${FUNCNAME[-1]}:${FUNCNAME[2]-unset}|${BASH_LINENO[0]}:${BASH_LINENO[-1]}:${BASH_LINENO[2]-unset}\"; }; f", "shadow:parent:unset|1:0:unset\n"],
  ["unset scalar shadow", "unset FUNCNAME; FUNCNAME=shadow; f() { echo \"${FUNCNAME[0]}:${FUNCNAME[1]-unset}|${BASH_LINENO[0]}:${BASH_LINENO[1]-unset}\"; }; f", "shadow:unset|1:0\n"],
  ["nameref and indirect elements", "f() { local -n names=FUNCNAME lines=BASH_LINENO; ref=\"FUNCNAME[-1]\"; echo \"${names[0]}:${names[-1]}:${!ref}|${lines[0]}:${lines[-1]}\"; }; f", "f:main:main|1:0\n"],
] as const) {
  for (const middleware of [false, true]) {
    test(`caller element ${name}, middleware=${middleware}`, async t => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
      t.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    });
  }
}
