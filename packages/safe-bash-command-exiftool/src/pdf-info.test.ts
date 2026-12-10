import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { appendIncrementalRevision, cosDict, cosString, parseCosDocument } from "@poe-code/pdf-ast";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import type { CommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, createExiftoolArguments, evalSyncExiftool } from "./index.js";
import { inspectPdf } from "./pdf.js";
import { Resources, ResourceLimitError } from "./resources.js";
const decoder = new TextDecoder();

async function invoke(args: readonly string[], fs = createMemoryFuseFileSystem(), argumentValues?: CommandArguments) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const res = await createExiftoolCommand().execute({ command: "exiftool",
    args,
    ...(argumentValues ? { argumentValues } : {}),
    cwd: "/",
    env: {},
    fs: fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(b: Uint8Array) { stdout.push(new Uint8Array(b)); } },
    stderr: { async write(b: Uint8Array) { stderr.push(new Uint8Array(b)); } },
  });
  const join = (arr: Uint8Array[]) => {
    const len = arr.reduce((s, c) => s + c.byteLength, 0);
    const out = new Uint8Array(len);
    let p = 0;
    for (const c of arr) { out.set(c, p); p += c.byteLength; }
    return decoder.decode(out);
  };
  return { exitCode: res.exitCode, stdout: join(stdout), stderr: join(stderr), fs };
}

function createTwoPagePdfBytes(): Uint8Array {
  const pdf = `%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>
endobj
5 0 obj
<< /Title (Original Financial Report) /Author (Risk Team) /Subject (Q3 Audit) /Keywords (finance, audit) /Producer (@poe-code/pdf-ast) >>
endobj
xref
0 6
0000000000 65535 f 
trailer
<< /Size 6 /Root 1 0 R /Info 5 0 R >>
startxref
380
%%EOF
`;
  return new TextEncoder().encode(pdf);
}

// veraPDF-corpus bb75f4f0073d9350dfd058c0162a367e6fadf25e:
// PDF_A-1b/6.7 Metadata/6.7.2 Properties/veraPDF test suite 6-7-2-t09-pass-m.pdf
// SHA256 12d8fb5bd9f753fab7a5c6fd0495c7f40fc2131b3da8ec21764f53a466f28851
test("PDF bookmark titles never become document metadata across public routes", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/verapdf-no-info-outlines.pdf", import.meta.url)));
  const snapshot = original.slice();
  const signal = new AbortController().signal;
  const typedRead = createExiftoolArguments({ files: ["input.pdf"], tags: ["Title"], format: "json" }, { signal });
  const typedWrite = createExiftoolArguments({ files: ["input.pdf"], assignments: [{ name: "Subject", operation: "set", value: "QA subject" }], destination: "edited.pdf" }, { signal });
  for (const typed of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", original);
    const readArgs = typed ? typedRead.args : ["-j", "-Title", "input.pdf"];
    const result = await invoke(readArgs, fs, typed ? typedRead : undefined);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout)[0].Title, undefined);
    assert.equal(JSON.parse(evalSyncExiftool(undefined, readArgs, () => original)!)[0].Title, undefined);
    assert.equal(JSON.parse((await invoke(["-j", "input.pdf"], fs)).stdout)[0].Title, undefined);
    const args = typed ? typedWrite.args : ["-Subject=QA subject", "-o", "edited.pdf", "input.pdf"];
    const written = await invoke(args, fs, typed ? typedWrite : undefined);
    assert.equal(written.exitCode, 0, written.stderr);
    const edited = await readFuseFile(fs, "/edited.pdf");
    // Incremental editing preserves every original byte, including XMP, ICC and outlines.
    assert.deepEqual(edited.subarray(0, original.length), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), snapshot);
    let syncEdited: Uint8Array | undefined;
    assert.ok(evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined, (_path, bytes) => { syncEdited = bytes; return true; }));
    assert.deepEqual(syncEdited, edited);
    const metadata = JSON.parse((await invoke(["-j", "edited.pdf"], fs)).stdout)[0];
    assert.equal(metadata.Title, undefined);
    assert.equal(metadata.Subject, "QA subject");
  }
  assert.deepEqual(original, snapshot);
});

for (const [infoRef, title] of [["", undefined], ["/Info 6 0 R", undefined], ["/Info 5 0 R", "Original Financial Report"], ["/Info 99 0 R", undefined]] as const) {
  test(`PDF only reads referenced Info fields: ${infoRef || "absent"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pdf = decoder.decode(createTwoPagePdfBytes())
      .replace("/Info 5 0 R", infoRef)
      .replace("xref\n", "6 0 obj\n<< >>\nendobj\nxref\n");
    await writeFuseFile(fs, "/input.pdf", new TextEncoder().encode(pdf));
    assert.equal(JSON.parse((await invoke(["-j", "input.pdf"], fs)).stdout)[0].Title, title);
    const result = await invoke(["-Author=QA author", "-o", "edited.pdf", "input.pdf"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse((await invoke(["-j", "edited.pdf"], fs)).stdout)[0].Title, title);
  });
}

for (const source of ["no-info", "no-producer", "producer", "xmp"] as const) {
  for (const [name, value] of [[source === "xmp" ? "Subject" : "Author", "QA author"], [source === "xmp" ? "Comment" : "Title", "Résumé 東京"], ["Producer", "Requested producer"]] as const) {
    if (source === "xmp" && name === "Producer") continue; // Unsupported writes are covered by pdf-xmp-write.test.ts.
    test(`PDF edits preserve Producer provenance across public routes: ${source}, ${name}`, async () => {
      const original = source === "xmp"
        ? new Uint8Array(await readFile(new URL("./fixtures/verapdf-rdf-attributes.pdf", import.meta.url)))
        : new TextEncoder().encode(decoder.decode(createTwoPagePdfBytes())
          .replace("/Info 5 0 R", source === "no-info" ? "" : "/Info 5 0 R")
          .replace("/Producer (@poe-code/pdf-ast)", source === "producer" ? "/Producer (Known producer)" : ""));
      const snapshot = original.slice();
      const typed = createExiftoolArguments({ files: ["input.pdf"], assignments: [{ name, operation: "set", value }], destination: "edited.pdf" }, { signal: new AbortController().signal });
      const args = [`-${name}=${value}`, "-o", "edited.pdf", "input.pdf"];
      const expectedProducer = name === "Producer" ? value : source === "producer" ? "Known producer" : undefined;
      let commandBytes: Uint8Array | undefined;
      for (const route of ["command", "typed", "sync"]) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", original);
        let edited: Uint8Array | undefined;
        if (route === "sync") {
          assert.ok(evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined, (_path, bytes) => { edited = bytes; return true; }));
        } else {
          const result = await invoke(route === "typed" ? typed.args : args, fs, route === "typed" ? typed : undefined);
          assert.equal(result.exitCode, 0, result.stderr);
          edited = await readFuseFile(fs, "/edited.pdf");
        }
        assert.ok(edited);
        assert.deepEqual(edited.subarray(0, original.length), snapshot);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), snapshot);
        if (route === "command") commandBytes = edited;
        else assert.deepEqual(edited, commandBytes);
        // Inspect the appended Info dictionary: XMP Producer can mask it in readback.
        const appended = decoder.decode(edited.subarray(original.length));
        assert.equal(appended.includes("/Producer "), expectedProducer !== undefined, `${route}: ${appended}`);
        if (expectedProducer) assert.ok(appended.includes(`/Producer (${expectedProducer})`), appended);
        const metadata = JSON.parse(evalSyncExiftool(undefined, ["-j", "edited.pdf"], () => edited)!)[0];
        assert.equal(metadata[name], value);
        assert.equal(metadata.Producer, source === "xmp" ? "veraPDF Test Builder 1.0 " : expectedProducer);
      }
      assert.deepEqual(original, snapshot);
    });
  }
}

test("PDF decompressed streams supply XMP fallback but never Info fields", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = deflateSync('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:title><rdf:Alt><rdf:li>XMP title</rdf:li></rdf:Alt></dc:title><!-- /Title (Stream title) --></rdf:Description></rdf:RDF>');
  for (const info of [true, false]) {
    const base = decoder.decode(createTwoPagePdfBytes()).replace("/Type /Catalog", "/Type /Catalog /Metadata 6 0 R").replace("/Info 5 0 R", info ? "/Info 5 0 R" : "");
    const bytes = Buffer.concat([Buffer.from(base + `\n6 0 obj\n<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`), compressed, Buffer.from("\nendstream\nendobj\n")]);
    await writeFuseFile(fs, "/input.pdf", bytes);
    const result = await invoke(["-j", "input.pdf"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout)[0].Title, "XMP title");
  }
});

for (const date of ["D:20201231123456Z", "D:20201231123456+05'30'", "D:20201231123456-06'00'", "D:20201231", "D:2020", "", "2016-02-01T13:19:21.125-06:30"]) {
  for (const [assignment, encodedAssignment] of [[undefined, undefined],
    ["2024:06:15 09:08:07-03:30", "D:20240615090807-03'30'"], ["2024:06:15", "D:20240615"],
    ["2024:02:29 23:59:58.125-06:30", "D:20240229235958-06'30'"],
    ["2024-02-29T23:59:58.123456+05:30", "D:20240229235958+05'30'"],
    ["2024:02:29 23:59:58.0Z", "D:20240229235958Z"],
    ["2024:02:29 23:59:58.999", "D:20240229235958"]]) {
    test(`PDF date storage survives all edit routes: ${date || "absent"}, assignment ${assignment}`, async () => {
      const xmp = date.includes("T");
      const fields = date && !xmp ? `/CreationDate (${date}) /ModDate (${date})` : "";
      const original = new TextEncoder().encode(decoder.decode(createTwoPagePdfBytes()).replace("/Subject (Q3 Audit)", fields).replace("/Type /Catalog", xmp ? "/Type /Catalog /Metadata 6 0 R" : "/Type /Catalog")
        + (xmp ? `
6 0 obj
<< /Type /Metadata /Subtype /XML >>
stream
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreateDate="${date}" xmp:ModifyDate="${date}"/></rdf:RDF>
endstream
endobj` : ""));
      const assignments = [{ name: "Subject", operation: "set" as const, value: "QA subject" },
        ...(assignment ? [{ name: "CreateDate", operation: "set" as const, value: assignment }] : [])];
      const typed = createExiftoolArguments({ files: ["input.pdf"], assignments, destination: "edited.pdf" }, { signal: new AbortController().signal });
      const args = ["-Subject=QA subject", ...(assignment ? [`-CreateDate=${assignment}`] : []), "-o", "edited.pdf", "input.pdf"];
      const storedDate = xmp ? "" : date;
      const expectedCreate = encodedAssignment ?? storedDate;
      for (const route of ["command", "typed", "sync"]) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", original);
        let edited: Uint8Array | undefined;
        if (route === "sync") {
          assert.ok(evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined, (_path, bytes) => { edited = bytes; return true; }));
        } else {
          const result = await invoke(route === "typed" ? typed.args : args, fs, route === "typed" ? typed : undefined);
          assert.equal(result.exitCode, 0, result.stderr);
          edited = await readFuseFile(fs, "/edited.pdf");
        }
        assert.ok(edited);
        assert.deepEqual(edited.subarray(0, original.length), original);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
        const metadata = JSON.parse(evalSyncExiftool(undefined, ["-j", "-ModifyDate", "edited.pdf"], () => edited)!)[0];
        if (xmp) assert.equal(metadata.ModifyDate, "2016:02:01 13:19:21.125-06:30");
        const appended = decoder.decode(edited.subarray(original.length));
        for (const [key, expected] of [["CreationDate", expectedCreate], ["ModDate", storedDate]]) {
          if (expected) assert.ok(appended.includes(`/${key} (${expected})`), `${route}: ${appended}`);
          else assert.ok(!appended.includes(`/${key} `), appended);
        }
      }
    });
  }
}

for (const [fixture, author] of [
  ["input", "veraPDF Consortium"], ["clean", "veraPDF Consortium"],
  ["distinct-author", "Distinct Info author"], ["distinct-uncompressed", "Distinct Info author"],
  ["uncompressed", "veraPDF Consortium"], ["xmp-only", undefined],
] as const) {
  test(`PDF compressed Info preserves Author identity across public reads: ${fixture}`, async () => {
    const bytes = new Uint8Array(await readFile(new URL(`./fixtures/compressed-info-${fixture}.pdf`, import.meta.url)));
    const snapshot = bytes.slice();
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const typed = createExiftoolArguments({ files: ["input.pdf"], format: "json", tags: ["Author", "Creator", "CreatorTool", "Producer", "CreateDate", "ModifyDate"] }, { signal: new AbortController().signal });
    for (const args of [["-j", "-Author", "-Creator", "-CreatorTool", "-Producer", "-CreateDate", "-ModifyDate", "input.pdf"], typed.args]) {
      const result = await invoke(args, fs, args === typed.args ? typed : undefined);
      assert.equal(result.exitCode, 0, result.stderr);
      const metadata = JSON.parse(result.stdout)[0];
      assert.equal(metadata.Author, author);
      assert.equal(metadata.Creator, "veraPDF Consortium");
      assert.equal(metadata.CreatorTool, "veraPDF Test Builder");
      assert.equal(metadata.Producer, "veraPDF Test Builder 1.0 ");
      assert.equal(metadata.CreateDate, "2017:10:04 15:15:09+03:00");
      assert.equal(metadata.ModifyDate, "2017:10:04 15:15:09+03:00");
      assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), snapshot);
    assert.deepEqual(bytes, snapshot);
  });
}

test("PDF newer Info revisions supersede compressed Info", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/compressed-info-clean.pdf", import.meta.url)));
  const document = parseCosDocument(original);
  const reference = document.infoRef!;
  const bytes = appendIncrementalRevision(original, document, [{
    objectNumber: reference.objectNumber, generationNumber: reference.generationNumber,
    value: cosDict({ Author: cosString("Current author") }),
  }]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const typed = createExiftoolArguments({ files: ["input.pdf"], format: "json", tags: ["Author"] }, { signal: new AbortController().signal });
  for (const args of [["-j", "-Author", "input.pdf"], typed.args]) {
    const result = await invoke(args, fs, args === typed.args ? typed : undefined);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.pdf", Author: "Current author" }]);
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), bytes);
});

for (const fixture of ["catalog-noinfo", "catalog-uncompressed", "catalog-incremental", "unicode-info"]) {
  test(`PDF compressed catalog resolves active XMP across public reads: ${fixture}`, async () => {
    const bytes = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.pdf`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const typed = createExiftoolArguments({ files: ["input.pdf"], format: "json", tags: ["Author", "Creator", "CreatorTool", "Producer"] }, { signal: new AbortController().signal });
    for (const args of [["-j", "-Author", "-Creator", "-CreatorTool", "-Producer", "input.pdf"], typed.args]) {
      const result = await invoke(args, fs, args === typed.args ? typed : undefined);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.pdf",
        ...(fixture === "catalog-noinfo" ? {} : { Author: "QA 日本語 café" }),
        Creator: "veraPDF Consortium", CreatorTool: "veraPDF Test Builder",
        Producer: fixture === "catalog-incremental" ? "Active XMP producer" : "veraPDF Test Builder 1.0 ",
      }]);
      assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), bytes);
  });
}

test("PDF compressed catalog XMP is charged to the decoded byte budget", async () => {
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/catalog-noinfo.pdf", import.meta.url)));
  const resources = new Resources({ signal: new AbortController().signal });
  inspectPdf(bytes, resources);
  assert.ok(resources.usage.decoded > bytes.length + 256);
  assert.throws(() => inspectPdf(bytes, new Resources({
    signal: new AbortController().signal, maxDecodedBytes: resources.usage.decoded - 1,
  })), ResourceLimitError);
});
