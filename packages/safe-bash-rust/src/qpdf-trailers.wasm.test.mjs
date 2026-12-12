import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-trailer-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf trailer inspection matches backend expectations: ${fixture.corpus}/${fixture.name}`, async () => {
  const {cases} = JSON.parse(readFileSync(new URL(`../tests/fixtures/${fixture.corpus}.json`, import.meta.url), "utf8"));
  const bytes = Buffer.from(cases[fixture.name].pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  // Native Rust snapshots retain backend-specific recovery diagnostics.
  // The trailerless regression below checks native QPDF status and stdout.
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

test("qpdf catalog type repair reaches object and JSON inspection", async () => {
  const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/strict-catalogs.json", import.meta.url), "utf8"));
  for (const name of ["missingType", "invalidType", "indirectType", "size"]) {
    const fixture = cases[name];
    const bytes = Buffer.from(Buffer.from(fixture.pdf, "base64").toString().replace("/Size 12", "/Size 4"));
    const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
    try {
      assert.equal(shell._companion, null);
      for (const operation of ["--show-object=1", "--json --json-key=qpdf"]) {
        const report = fixture.reports[operation];
        const stdout = Buffer.from(report.stdout, "base64").toString().replace('"/Size": 12', '"/Size": 4');
        for (const flags of ["", "--warning-exit-0", "--no-warn", "--no-warn --warning-exit-0"]) {
          const command = `qpdf in.pdf ${operation} ${flags}`;
          const result = await shell.exec(command);
          const repaired = name === "missingType" || name === "invalidType";
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
            repaired && !flags.includes("--warning-exit-0") ? 3 : 0,
            stdout,
            repaired && !flags.includes("--no-warn") ? report.stderr : "",
          ], `${name}/${command}`);
          assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
          assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
        }
      }
    } finally {await shell.dispose();}
  }
});

test("qpdf trailerless recovery exposes the catalog without synthesizing Size", async () => {
  const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/recovered-catalogs.json", import.meta.url), "utf8"));
  const original = Buffer.from(cases["catalog-without-trailer"].pdf, "base64");
  assert.equal(original.length, 207);
  assert.ok(original.toString().endsWith("%%EOF\n"));
  for (const bytes of [original, Buffer.from(original.toString().replace("%%EOF", "trailer << /Root 1 0 R >>\n%%EOF"))]) {
    for (const [operation, stdout] of [["--show-object=trailer", "<< /Root 1 0 R >>\n"], ["--show-npages", "1\n"], ["out.pdf", ""]]) {
      const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
      try {
        assert.equal(shell._companion, null);
        const result = await shell.exec(`qpdf in.pdf ${operation}`);
        assert.deepEqual([result.exitCode, result.stdout], [3, stdout]);
        assert.ok(result.stderr.includes("cross-reference table"));
        assert.ok(result.stderr.includes("operation succeeded with warnings"));
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
        if (operation === "out.pdf") {
          const reopened = await shell.exec("qpdf out.pdf --show-npages");
          assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "1\n", ""]);
        } else {
          assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
        }
      } finally {await shell.dispose();}
    }
  }
});
