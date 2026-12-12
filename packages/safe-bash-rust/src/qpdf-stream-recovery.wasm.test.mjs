import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/stream-recovery.json", import.meta.url), "utf8"));
const {cases: reference} = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-stream-parity.json", import.meta.url), "utf8"));

for (const [name, {pdf}] of Object.entries(cases)) test(`qpdf stream recovery preserves reports and native output routing: ${name}`, async () => {
  const {reports, rewritten} = reference[name];
  const bytes = Buffer.from(pdf, "base64");
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const [flags, reference] of Object.entries(reports)) for (const zero of [false, true]) {
      const want = reference.native ?? reference;
      const result = await bash.exec(`qpdf in.pdf ${flags}${zero ? " --warning-exit-0" : ""}`);
      assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes), result.stderr],
        [zero && want.status === 3 ? 0 : want.status, Buffer.from(want.stdout, "base64"), want.stderr], `${flags}/${zero}`);
    }
    const written = await bash.exec("qpdf in.pdf --stream-data=uncompress out.pdf");
    const page = await bash.exec("qpdf out.pdf --show-pages");
    const stream = page.stdout.split("content:\n")[1].trim().split(" ")[0];
    const output = await bash.exec(`qpdf out.pdf --show-object=${stream} --raw-stream-data`);
    assert.deepEqual([output.exitCode, output.stderr, Buffer.from(output.stdoutBytes)],
      [0, "", Buffer.from(rewritten.stream, "base64")]);
    assert.equal((await bash.exec(`qpdf out.pdf --show-object=${stream}`)).stdout, rewritten.dictionary);
    assert.equal(written.exitCode, reports["--stream-data=uncompress out.pdf"].status);
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

for (const [name, {pdf}] of Object.entries(cases)) test(`qpdf stream recovery bounds inspection output and preserves input: ${name}`, async () => {
  const bytes = Buffer.from(pdf, "base64");
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    const measured = await bash.exec("qpdf in.pdf --show-object=4");
    const limit = measured.stdoutBytes.length + Buffer.byteLength(measured.stderr);
    assert.deepEqual(await bash.exec("qpdf in.pdf --show-object=4", {limits: {maxOutputBytes: limit}}), measured);
    const diagnostic = "qpdf: output byte limit exceeded\n";
    if (Buffer.byteLength(diagnostic) <= limit - 1) {
      const bounded = await bash.exec("qpdf in.pdf --show-object=4", {limits: {maxOutputBytes: limit - 1}});
      assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [2, "", diagnostic]);
      assert.deepEqual(bounded.stdoutBytes, new Uint8Array());
      assert.ok(bounded.stdoutBytes.length + Buffer.byteLength(bounded.stderr) <= limit - 1);
    } else {
      await assert.rejects(bash.exec("qpdf in.pdf --show-object=4", {limits: {maxOutputBytes: limit - 1}}),
        {name: "ShellLimitError", limit: "maxOutputBytes"});
    }
    await assert.rejects(bash.exec("qpdf in.pdf --show-object=4", {limits: {maxOutputBytes: Buffer.byteLength(diagnostic) - 1}}),
      {name: "ShellLimitError", limit: "maxOutputBytes"});
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});
