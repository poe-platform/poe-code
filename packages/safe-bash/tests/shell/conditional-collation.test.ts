import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("ordering reuses one validated collator per normalized locale within an execution", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const locales: unknown[] = [];
  context.mock.method(Intl, "Collator", new Proxy(Intl.Collator, {
    construct(target, args) {
      locales.push(args[0]);
      return Reflect.construct(target, args);
    },
  }));
  const validation = context.mock.method(Intl.Collator, "supportedLocalesOf");
  const source = 'for loc in de_DE.UTF-8 de-DE.utf8; do LC_ALL=$loc; for i in {1..20}; do [[ ä < z && z > ä ]] || break; done; say "$i:$?"; done';
  for (let execution = 1; execution <= 2; execution++) {
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "20:0\n20:0\n", ""]);
    assert.deepEqual(locales, Array(execution).fill("de-DE"));
    assert.equal(validation.mock.callCount(), execution);
  }
});

test("ordering follows locale changes and LC_ALL, LC_COLLATE, LANG precedence", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    LANG=de_DE.UTF-8
    [[ ä < z ]]; say "$?"
    LC_COLLATE=sv_SE.UTF-8
    [[ ä > z ]]; say "$?"
    LC_ALL=de_DE.UTF-8
    [[ ä < z ]]; say "$?"
    unset LC_ALL
    [[ ä > z ]]; say "$?"
    unset LC_COLLATE
    [[ ä < z ]]; say "$?"
  `);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "0\n0\n0\n0\n0\n", ""]);
});

test("C ordering bypasses a cached collator and unsupported locales still fail", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const locales: unknown[] = [];
  context.mock.method(Intl, "Collator", new Proxy(Intl.Collator, {
    construct(target, args) {
      locales.push(args[0]);
      return Reflect.construct(target, args);
    },
  }));
  const result = await shell.exec(`
    LC_ALL=de_DE.UTF-8; [[ ä < z ]]; say "$?"
    for loc in C POSIX C.UTF-8 C.utf8; do
      LC_ALL=$loc; [[ ä > z && z < ä ]]; say "$?"
    done
    for loc in zz_ZZ.UTF-8 de_DE.ISO-8859-1 de_DE.UTF-8; do
      LC_ALL=$loc; [[ ä < z ]]; say "$?"
    done
  `);
  assert.deepEqual([result.exitCode, result.stdout], [0, "0\n0\n0\n0\n0\n2\n2\n0\n"]);
  assert.equal(result.stderr.split("collation locale: unsupported conditional profile").length - 1, 2);
  assert.deepEqual(locales, ["de-DE"]);
});
