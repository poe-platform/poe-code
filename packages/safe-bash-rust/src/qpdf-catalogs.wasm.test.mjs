import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-catalog-parity.json", import.meta.url), "utf8"));
const sources = Object.fromEntries(["strict-catalogs", "recovered-catalogs"].map(corpus => [corpus,
  JSON.parse(readFileSync(new URL(`../tests/fixtures/${corpus}.json`, import.meta.url), "utf8")).cases]));
for (const fixture of fixtures) test(`qpdf catalog behavior matches recorded expectations: ${fixture.corpus}/${fixture.name}/${fixture.flags}`, async () => {
  const bytes = Buffer.from(sources[fixture.corpus][fixture.name].pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "original"}});
  try {
    const command = "qpdf in.pdf " + fixture.flags;
    const result = await shell.exec(command);
    const expected = fixture.native ?? fixture;
    assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
      [expected.status, expected.stderr, Buffer.from(expected.stdout, "base64")]);
    if (fixture.outputPages !== undefined && expected.status !== 2) {
      const output = await shell.exec("qpdf out.pdf --show-npages");
      assert.deepEqual([output.exitCode, output.stdout, output.stderr], [0, `${fixture.outputPages}\n`, ""]);
    } else assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("original"));
    if (fixture.replacementPages !== undefined && expected.status !== 2) {
      const output = await shell.exec("qpdf in.pdf --show-npages");
      assert.deepEqual([output.exitCode, output.stdout, output.stderr], [0, `${fixture.replacementPages}\n`, ""]);
    } else assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
    if (fixture.stderr && (fixture.corpus === "strict-catalogs" && (fixture.flags.startsWith("--show") || fixture.flags === "--check") || fixture.flags === "--show-npages")) {
      const limit = result.stdoutBytes.length + Buffer.byteLength(result.stderr);
      const exact = await shell.exec(command, {limits: {maxOutputBytes: limit}});
      assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [result.exitCode, result.stdout, result.stderr]);
      await shell.exec(command, {limits: {maxOutputBytes: limit - 1}}).then(limited => {
        assert.equal(limited.exitCode, 2);
        assert.equal(limited.stderr, "qpdf: output byte limit exceeded\n");
      }, error => assert.deepEqual({name: error.name, limit: error.limit}, {name: "ShellLimitError", limit: "maxOutputBytes"}));
    }
  } finally {await shell.dispose();}
});

// Native QPDF 12.4.2 rejects the latest strict trailer without Root.
for (const corrected of [false, true]) for (const flag of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
  test(`qpdf latest incremental root (${corrected ? "corrected" : "missing"}): ${flag}`, async () => {
    const missing = Buffer.from(sources["strict-catalogs"].incrementMissing.pdf, "base64").toString();
    const input = new TextEncoder().encode(corrected ? missing.replace("/Size 4 /Prev 145", "/Size 4 /Prev 145 /Root 1 0 R") : missing);
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input, "/out.pdf": "KEEP" } });
    try {
      const result = await shell.exec(`qpdf in.pdf ${flag}`);
      assert.equal(result.exitCode, corrected ? 0 : 2, result.stderr);
      assert.equal(result.stderr, corrected ? "" : "qpdf: in.pdf: unable to find /Root dictionary\n");
      if (!corrected) assert.equal(result.stdout, "");
      if (corrected && flag === "--show-npages") assert.equal(result.stdout, "0\n");
      if (corrected && flag === "out.pdf") {
        const pages = await shell.exec("qpdf out.pdf --show-npages");
        assert.deepEqual([pages.exitCode, pages.stdout, pages.stderr], [0, "0\n", ""]);
      } else assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
    } finally { await shell.dispose(); }
  });
}

for (const name of ["indirectType", "size", "missingType", "invalidType"]) {
  for (const operation of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
    test(`qpdf catalog Type resolution: ${name}/${operation}`, async () => {
      const fixture = sources["strict-catalogs"][name];
      const source = Buffer.from(fixture.pdf, "base64");
      // Correct the direct /Catalog control's trailer object count.
      const input = name === "size" ? Buffer.from(source.toString().replace("/Size 12", "/Size 4")) : source;
      const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
      try {
        const result = await shell.exec(`qpdf in.pdf ${operation}`);
        const expected = name === "size" ? {
          status: 0, stderr: "", stdout: Buffer.from(operation === "--show-object=trailer" ? "<< /Root 1 0 R /Size 4 >>\n" : operation === "--show-npages" ? "0\n" : "").toString("base64"),
        } : fixture.reports[operation];
        assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
          [expected.status, expected.stderr, Buffer.from(expected.stdout, "base64")]);
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
        if (operation === "out.pdf" && (name === "indirectType" || name === "size")) {
          const output = await shell.exec("qpdf out.pdf --show-npages");
          assert.deepEqual([output.exitCode, output.stdout, output.stderr], [0, "0\n", ""]);
        }
      } finally { await shell.dispose(); }
    });
  }
}
