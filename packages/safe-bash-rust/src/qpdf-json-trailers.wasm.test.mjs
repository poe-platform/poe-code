import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import {createRustWasmBash} from "./index.js";

// Captured with native qpdf 12.4.2: LC_ALL=C TZ=UTC qpdf in.pdf <fixture.flags>.
// Input bytes are cases[fixture.name].pdf; corpus SHA-256 values at capture:
// json-null-references.json: e9770d432fd1334d4e18cce7d4c9914869aaa4bd6f4ec4b495ade6fc349f7e96
// json-string-metadata.json: 09604ec52f188fa94d33a932417e7a46319c394006cf16282e81e2b4352a1f04
// repaired-name-trees.json: fe6fa218f122d8bfe07273781eaac286b8e988ba3a5cbc1b7bcdcc81806fe0ad
const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-json-trailer-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf physical JSON trailer reports match native qpdf 12.4.2: ${fixture.corpus}/${fixture.name}/${fixture.flags}`, async () => {
  const {cases} = JSON.parse(readFileSync(new URL(`../tests/fixtures/${fixture.corpus}.json`, import.meta.url), "utf8"));
  const bytes = Buffer.from(cases[fixture.name].pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    const result = await shell.exec(`qpdf in.pdf ${fixture.flags}`);
    assert.deepEqual([result.exitCode, result.stderr], [fixture.status, fixture.stderr]);
    assert.ok(Buffer.from(result.stdoutBytes).equals(Buffer.from(fixture.stdout, "base64")), "stdout bytes differ");
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await shell.dispose();}
});
