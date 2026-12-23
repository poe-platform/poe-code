import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-txt-merges/reference.json" with {type: "json"};

for (const {file, sha256, expected} of reference.cases) for (const filter of ["Text", "Text (encoded)"]) {
  it(`preserves recorded WASM table fields for ${file} through ${filter}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-txt-merges/${file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, `/${file}`, input);
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", `/${file}`]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, `/${file}`), input);
      const output = await readFuseFile(fs, `/output/${file.slice(0, file.lastIndexOf("."))}.txt`);
      if (filter === "Text") assert.deepEqual(output, new TextEncoder().encode(expected));
      else {
        // Encoded paragraph/table separator spacing is independent of cell geometry.
        const actual = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(output);
        const lines = actual.split("\n");
        assert.equal(lines.shift(), "\uFEFFBefore");
        assert.equal(lines.pop(), "");
        assert.equal(lines.pop(), "After");
        if (lines[0] === "") lines.shift();
        if (lines.at(-1) === "") lines.pop();
        assert.deepEqual(lines, expected.split("\n").slice(1, -2));
      }
    } finally {await fs.destroy();}
  });
}

for (const filter of ["Text", "Text (encoded)"]) it(`retains one empty box per combined vertical/horizontal merge through ${filter}`, async () => {
  const cell = (value: string, attrs = "") => `<table:table-cell${attrs}><text:p>${value}</text:p></table:table-cell>`;
  const covered = "<table:covered-table-cell/>";
  const row = (cells: string) => `<table:table-row>${cells}</table:table-row>`;
  const table = `<table:table>${row('<table:table-cell table:number-rows-spanned="3" table:number-columns-spanned="2"/>' + covered + cell("A &amp; Ω", ' table:number-rows-spanned="2"'))}${row(covered.repeat(3))}${row(covered.repeat(2) + cell("B2"))}${row(cell("C1") + cell("C2") + cell("C3"))}</table:table>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>${table}</office:text></office:body></office:document-content>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", `txt:${filter}:UTF8`, "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), new TextEncoder().encode("\uFEFF\tA & Ω\n\t\n\tB2\nC1\tC2\tC3\n" + (filter === "Text" ? "\n" : "")));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});

for (const filter of ["Text", "Text (encoded)"]) for (const failure of ["limit", "cancel"]) {
  it(`preserves source and existing TXT on ${failure} through ${filter}`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-txt-merges/merge-left.odt", import.meta.url)));
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel conversion");
    const previous = new TextEncoder().encode("previous output");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.txt", previous);
      await assert.rejects(async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", `txt:${filter}:UTF8`, "/input.odt"]),
        signal: controller.signal, stdin: toByteSource(""),
        stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}
      }), error => failure === "cancel" ? error === reason : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
    } finally {await fs.destroy();}
  });
}
