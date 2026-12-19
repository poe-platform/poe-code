import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPrintfCommands } from "safe-bash-command-printf";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("nested prefix assignments skip per-character wildcard escape detection", async context => {
  const payload = "a:b-".repeat(2048);
  const { shell } = setup({ env: { payload } });
  context.after(() => shell.dispose());
  const includes = String.prototype.includes;
  let escapes = 0;
  context.mock.method(String.prototype, "includes", function(this: string, search: string, position?: number) {
    if (this === "\\*?[]-^()|+!@:" || this === "\\*?[]-^!:") escapes++;
    return includes.call(this, search, position);
  });
  const result = await shell.exec('for i in {1..25}; do x="${payload#${prefix:-x}}"; done; [[ $x == "$payload" ]] && say "$i"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "25\n", ""]);
  assert.equal(escapes, 0, "plain assignment results must not prepare escaped patterns");

  const pattern = await shell.exec('case "$payload" in "${payload#${prefix:-x}}"*) say matched;; esac');
  assert.deepEqual([pattern.exitCode, pattern.stdout, pattern.stderr], [0, "matched\n", ""]);
  assert.ok(escapes >= payload.length, "instrumentation must observe consumers that need escaped patterns");
});

test("plain assignments preserve punctuation and mixed byte fragments", async context => {
  const punctuation = "\\*?[]-^()|+!@: é";
  const { shell } = setup({ env: { punctuation, LC_ALL: "C" } });
  for (const command of createPrintfCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(String.raw`raw=$'\xff'; ` + 'x="${punctuation#${prefix:-x}}""$raw":tail; printf %s "$x"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([...new TextEncoder().encode(punctuation), 255, ...new TextEncoder().encode(":tail")]));
});

test("plain assignments retain expansion byte and field limits", async context => {
  const { shell } = setup({ env: { payload: "é:" } });
  context.after(() => shell.dispose());
  const source = 'x="${payload:-x}""$payload"';
  const result = await shell.exec(source, { limits: { maxExpansionBytes: 1024, maxExpansionFields: 1 } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  await assert.rejects(shell.exec(source, { limits: { maxExpansionBytes: 5 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  await assert.rejects(shell.exec(source, { limits: { maxExpansionFields: 0 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionFields");
});

test("pathname expansion retains quoted and unquoted wildcard fragments", async context => {
  const { shell, fs } = setup({ env: { prefix: "a*" } });
  context.after(() => shell.dispose());
  for (const path of ["/a*one", "/abone"]) await writeFuseFile(fs, path, new Uint8Array());
  const result = await shell.exec('args "${prefix:-x}"* ${prefix:-x}* "${prefix:-x}*"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["a*one", "a*one", "abone", "a**"]);
});
