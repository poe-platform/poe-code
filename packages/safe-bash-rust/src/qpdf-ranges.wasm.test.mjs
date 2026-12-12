import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-range-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf range diagnostics match qualified expectations: ${fixture.corpus}/${fixture.name}/${fixture.args.join(" ")}`, async () => {
  const {cases} = JSON.parse(readFileSync(new URL(`../tests/fixtures/${fixture.corpus}.json`, import.meta.url), "utf8"));
  const bytes = Buffer.from(cases[fixture.name].pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
  // Native overrides are qualified against QPDF 12.4.2; other cases retain their original oracle.
  const expected = fixture.native ?? fixture;
  try {
    const result = await shell.exec("qpdf " + fixture.args.join(" "));
    assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
      [expected.status, expected.stderr, Buffer.from(expected.stdout, "base64")]);
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
    assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
  } finally {await shell.dispose();}
});
