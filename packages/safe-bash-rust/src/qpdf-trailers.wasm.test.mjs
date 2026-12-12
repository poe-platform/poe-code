import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-trailer-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf trailer inspection matches qualified expectations: ${fixture.corpus}/${fixture.name}`, async () => {
  const {cases} = JSON.parse(readFileSync(new URL(`../tests/fixtures/${fixture.corpus}.json`, import.meta.url), "utf8"));
  const bytes = Buffer.from(cases[fixture.name].pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  // Native overrides are qualified against QPDF 12.4.2; other cases retain their original oracle.
  const expected = fixture.native ?? fixture;
  try {
    const result = await shell.exec(`qpdf in.pdf ${fixture.flags}`);
    assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
      [expected.status, expected.stderr, Buffer.from(expected.stdout, "base64")]);
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await shell.dispose();}
});

test("qpdf recovered trailer selection preserves usable revisions and input bytes", async () => {
  const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/recovered-catalogs.json", import.meta.url), "utf8"));
  const original = Buffer.from(cases["latest-trailer-no-root"].pdf, "base64");
  for (const [suffix, expected] of [
    ["", "<< /Root 1 0 R /Size 4 >>\n"],
    ["trailer << /Root 1 0 R /Size 4 /Custom (latest) >>\n", "<< /Custom (latest) /Root 1 0 R /Size 4 >>\n"],
    ["trailer << /Root 1 0 R /Size 4 /Custom (latest) >>\ntrailer << /Info 1 0 R >>\n", "<< /Custom (latest) /Root 1 0 R /Size 4 >>\n"],
  ]) {
    const bytes = Buffer.concat([original, Buffer.from(suffix)]);
    const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
    try {
      for (const flags of ["", "--warning-exit-0"]) {
        const result = await shell.exec(`qpdf in.pdf --show-object=trailer ${flags}`);
        assert.equal(result.stdout, expected);
        assert.equal(result.exitCode, flags === "--warning-exit-0" ? 0 : 3);
        assert.ok(result.stderr.includes("Attempting to reconstruct cross-reference table"));
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
      }
    } finally {await shell.dispose();}
  }
});
