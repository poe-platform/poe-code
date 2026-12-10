import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// Original LibreOffice fixture; provenance is documented in biff-dropdown.test.ts.
const original = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/pivottable_rowcolpage_field_filter.xls", import.meta.url));
for (const route of ["async", "command"]) for (const format of ["csv", "pdf", "html"]) for (const corrupt of [false, true]) {
  test(`converts XLS dropdowns (${route}, ${format}, corrupt=${corrupt})`, async () => {
    const input = new Uint8Array(original), saved = new TextEncoder().encode("existing output");
    // The ordinary FtSbs subrecord still requires its declared bytes.
    if (corrupt) input[21328] = 255;
    const files = new Map([["/input.xls", input], [`/input.${format}`, saved]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--convert-to", format, "/input.xls"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, corrupt || format === "html" ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (corrupt || format === "html") {
      // This fixture also contains a pivot that editable HTML cannot preserve.
      assert.ok(("stderr" in result ? result.stderr : stderr).includes(format === "html" ? "Unsupported BIFF pivot" : "truncated"));
      assert.deepEqual(output, saved);
    } else {
      assert.ok(output.length > saved.length);
      if (format === "csv") {
        const text = new TextDecoder().decode(output);
        assert.equal(text, ",\nDouble3 field,(All)\n,\nSum - Amount,Double2 field\nOrder ID,2\n1,4270\n");
      }
    }
    assert.deepEqual(route === "async" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    assert.deepEqual(input, corrupt ? Uint8Array.from(original, (value, index) => index === 21328 ? 255 : value) : new Uint8Array(original));
  });
}
