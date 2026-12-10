import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-json-trailer-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf physical JSON trailer reports matches JavaScript: ${fixture.corpus}/${fixture.name}/${fixture.flags}`, async () => {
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
