import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

for (const indexed of [false, true]) {
  test(`unchanged DIRSTACK element reads do not traverse the stack (arrays: ${indexed})`, async context => {
    const { shell, commands } = setup({ cwd: "/", ...(indexed ? { extensions: [arraysExtension()] } : {}) });
    context.after(() => shell.dispose());
    let measuring = false;
    let traversed = 0;
    let compared = 0;
    commands.register({ name: "measure", execute({ args }) {
      measuring = args[0] === "start";
      return { exitCode: 0 };
    } });
    const iterate = Array.prototype[Symbol.iterator];
    context.after(() => { Array.prototype[Symbol.iterator] = iterate; });
    Array.prototype[Symbol.iterator] = function* (this: unknown[]) {
      const stack = this.length >= 32 && (this[0] === "/saved-0" || this[1] === "/saved-0");
      for (const entry of iterate.call(this)) {
        if (measuring && stack) traversed++;
        yield entry;
      }
      return undefined;
    };
    const get = IndexedBinding.prototype.get;
    context.mock.method(IndexedBinding.prototype, "get", function (this: IndexedBinding, index: Parameters<typeof get>[0]) {
      const value = get.call(this, index);
      if (measuring && value?.startsWith("/saved-")) compared++;
      return value;
    });
    const result = await shell.exec(`
      path=\${DIRSTACK[1]}
      measure start
      for i in {1..8}; do
        path=\${DIRSTACK[1]}
        path=\${DIRSTACK[i-i+1]}
        path=\${DIRSTACK[1]:-missing}
      done
      measure stop
      say "$path"
    `, { state: { cwd: "/", directoryStack: Array.from({ length: 32 }, (_, index) => `/saved-${index}`) } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/saved-0\n");
    assert.deepEqual({ compared, traversed }, { compared: 0, traversed: 0 });
  });
}

for (const [change, expected] of [
  ["cd /two", "/two:/saved"],
  ["pushd /two >/dev/null", "/two:/one"],
  ["pushd -n /two >/dev/null", "/one:/two"],
  ["popd >/dev/null", "/saved:"],
  ["dirs -c", "/one:"],
  ["DIRSTACK[1]=/two", "/one:/two"],
  ["DIRSTACK=(changed wrong)", "/one:/saved"],
  ['unset "DIRSTACK[1]"', "/one:/saved"],
  ["unset DIRSTACK; DIRSTACK=(ordinary saved)", "ordinary:saved"],
  ['f() { local DIRSTACK=(local other); : "${DIRSTACK[1]}"; }; f', "/one:/saved"],
  ['(cd /two; : "${DIRSTACK[1]}")', "/one:/saved"],
] as const) {
  test(`DIRSTACK binding remains current after ${change}`, async context => {
    const { shell, fs } = setup({ cwd: "/one", extensions: [arraysExtension()] });
    context.after(() => shell.dispose());
    for (const path of ["/one", "/two", "/saved"]) await mkdirFusePath(fs, path);
    const result = await shell.exec(`
      pushd -n /saved >/dev/null
      : "\${DIRSTACK[1]}"
      ${change}
      say "\${DIRSTACK[0]}:\${DIRSTACK[1]}"
      say "\${DIRSTACK[0]}:\${DIRSTACK[1]}"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}\n${expected}\n`);
  });
}
