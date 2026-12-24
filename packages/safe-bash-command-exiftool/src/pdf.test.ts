import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import type { CommandArguments } from "safe-bash-contracts/command";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { decodePdfString, dictGet, parseCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolCommand, createExiftoolArguments, evalSyncExiftool } from "./index.js";

const decoder = new TextDecoder();

// veraPDF corpus bb75f4f0073d9350dfd058c0162a367e6fadf25e,
// PDF_A-1b/6.7 Metadata/6.7.2 Properties/veraPDF test suite 6-7-2-t09-pass-m.pdf.
// The element control moves only the supported RDF attributes into property elements.
test("PDF RDF attributes and elements agree across command, typed and sync reads", async () => {
  const expected = {
    SourceFile: "input.pdf", Producer: "veraPDF Test Builder 1.0 ", Creator: "veraPDF Consortium",
    CreateDate: "2016:02:01 13:19:21+01:00", ModifyDate: "2016:02:01 13:19:21+01:00",
  };
  for (const form of ["attributes", "elements"]) {
    const bytes = await readFile(new URL(`./fixtures/verapdf-rdf-${form}.pdf`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const typed = createExiftoolArguments({ files: ["input.pdf"], format: "json", tags: ["Creator", "Author", "Producer", "CreateDate", "ModifyDate"] }, { signal: new AbortController().signal });
    for (const args of [["-j", "-Creator", "-Author", "-Producer", "-CreateDate", "-ModifyDate", "input.pdf"], ["-j", "-n", "-Creator", "-Author", "-CreateDate", "-ModifyDate", "-Producer", "input.pdf"], typed.args]) {
      const result = await invoke(args, fs, args === typed.args ? typed : undefined);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [expected]);
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), [expected]);
    }
    const all = await invoke(["-j", "input.pdf"], fs);
    assert.equal(JSON.parse(all.stdout)[0].CreatorTool, "veraPDF Test Builder");
    const args = ["-G1", "-s", "-Creator", "-Producer", "-CreateDate", "-ModifyDate", "-Author", "input.pdf"];
    const grouped = await invoke(args, fs);
    assert.equal(grouped.exitCode, 0, grouped.stderr);
    assert.deepEqual(grouped.stdout.trimEnd().split("\n").map(line => line.split(": ").map(part => part.trim())), [
      ["[XMP-dc]        Creator", "veraPDF Consortium"],
      ["[XMP-pdf]       Producer", "veraPDF Test Builder 1.0"],
      ["[XMP-xmp]       CreateDate", expected.CreateDate],
      ["[XMP-xmp]       ModifyDate", expected.ModifyDate],
    ]);
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), grouped.stdout);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(bytes));
  }
});

for (const fixture of ["verapdf-native-producer.pdf", "verapdf-native-producer-compacted.pdf"]) {
  test(`PDF reads active native-written Producer across public routes: ${fixture}`, async () => {
    const bytes = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
    const snapshot = bytes.slice();
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const typed = createExiftoolArguments({ files: ["input.pdf"], tags: ["Producer"], format: "json" }, { signal: new AbortController().signal });
    for (const args of [["-j", "-Producer", "input.pdf"], typed.args]) {
      const result = await invoke(args, fs, args === typed.args ? typed : undefined);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.pdf", Producer: "Assigned producer" }]);
      assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), snapshot);
    assert.deepEqual(bytes, snapshot);
  });
}

for (const revision of ["stream", "catalog", "root", "removed", "missing", "generation", "unrelated"] as const) {
  test(`PDF active metadata selection ignores obsolete streams: ${revision}`, async () => {
    const { deflateSync } = await import("node:zlib");
    const xml = (producer: string) => `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" pdf:Producer="${producer}"/></rdf:RDF>`;
    const old = `2 0 obj << /Type /Metadata >> stream
${xml("Old XMP")}
endstream
endobj
`;
    const compressed = deflateSync(Buffer.from(xml("Active XMP")));
    const currentRef = revision === "stream" ? "2 0" : revision === "generation" ? "2 1" : "4 0";
    const current = Buffer.concat([Buffer.from(`${currentRef} obj << /Type /Metadata /Filter /FlateDecode >> stream
`), compressed, Buffer.from("\nendstream\nendobj\n")]);
    const catalog = revision === "removed" ? "" : `/Metadata ${revision === "missing" ? "99 0" : currentRef} R`;
    const update = revision === "stream" || revision === "unrelated" ? "" : `${revision === "root" ? "5" : "1"} 0 obj << /Type /Catalog ${catalog} >> endobj
`;
    const bytes = Buffer.concat([Buffer.from(`%PDF-1.7
1 0 obj << /Type /Catalog /Metadata 2 0 R >> endobj
${old}3 0 obj << /Producer (Info producer) >> endobj
trailer << /Root 1 0 R /Info 3 0 R >>
%%EOF
`), current,
      Buffer.from(update + (revision === "root" ? "trailer << /Root 5 0 R >>\n" : "trailer << /Info 3 0 R >>\n") + "%%EOF")]);
    const expected = revision === "removed" || revision === "missing" ? "Info producer" : revision === "unrelated" ? "Old XMP" : "Active XMP";
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const typed = createExiftoolArguments({ files: ["input.pdf"], tags: ["Producer"], format: "json" }, { signal: new AbortController().signal });
    for (const args of [["-j", "-Producer", "input.pdf"], typed.args]) {
      const result = await invoke(args, fs, args === typed.args ? typed : undefined);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.pdf", Producer: expected }]);
      assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(bytes));
  });
}

test("PDF XMP creator sequences retain ordered lists across command, typed and sync reads", async () => {
  const { deflateSync } = await import("node:zlib");
  for (const compressed of [false, true]) for (const info of [false, true]) for (const multiple of [false, true]) {
    const creators = ["Šampūnas & 東京", ...(multiple ? ["Second creator", "Šampūnas & 東京"] : [])];
    const xml = `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:d="http://purl.org/dc/elements/1.1/"><r:Description>
      <d:creator><r:Seq>${creators.map(value => `<r:li>${value.replaceAll("&", "&amp;")}</r:li>`).join("")}</r:Seq></d:creator>
      <d:title><r:Alt><r:li xml:lang="x-default">Default title</r:li><r:li xml:lang="fr">Titre</r:li></r:Alt></d:title>
      <d:description><r:Alt><r:li xml:lang="x-default">Default description</r:li><r:li xml:lang="fr">Description</r:li></r:Alt></d:description>
    </r:Description></r:RDF>`;
    const stream = compressed ? deflateSync(Buffer.from(xml)) : Buffer.from(xml);
    const bytes = Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${stream.length}${compressed ? " /Filter /FlateDecode" : ""} >>\nstream\n`), stream,
      Buffer.from('\nendstream\nendobj\n' + (info ? '2 0 obj\n<< /Creator (InfoMaker) >>\nendobj\ntrailer << /Info 2 0 R >>\n' : '') + '%%EOF'),
    ]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    for (const format of ["json", "text"] as const) for (const duplicates of [false, true]) {
      const tags = ["Creator", "Title", "Description"];
      const typed = createExiftoolArguments({ files: ["input.pdf"], tags, format, duplicates, ...(format === "text" ? { groupFamily: 1, style: "short" } : {}) }, { signal: new AbortController().signal });
      const raw = [...(format === "json" ? ["-j"] : ["-G1", "-s"]), ...(duplicates ? ["-a"] : []), ...tags.map(tag => "-" + tag), "input.pdf"];
      for (const args of [raw, typed.args]) {
        const result = await invoke(args, fs, args === typed.args ? typed : undefined);
        assert.equal(result.exitCode, 0, result.stderr);
        if (format === "json") {
          const expected = [{ SourceFile: "input.pdf", Creator: multiple ? creators : creators[0], Title: "Default title", Description: "Default description" }];
          assert.deepEqual(JSON.parse(result.stdout), expected);
          assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), expected);
        } else {
          assert.deepEqual(result.stdout.trimEnd().split("\n").map(line => line.split(": ").map(part => part.trim())), [
            ["[XMP-dc]        Creator", creators.join(", ")],
            ...(info && duplicates ? [["[PDF]           Creator", "InfoMaker"]] : []),
            ["[XMP-dc]        Title", "Default title"],
            ["[XMP-dc]        Description", "Default description"],
          ]);
          assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(bytes));
  }
});

test("PDF XMP identity survives Unicode, real Info controls and unrelated edits", async () => {
  for (const source of ["xmp", "info", "none"]) {
    const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><rdf:Description dc:creator="QA — Šampūnas &amp; metadata" xmp:CreatorTool="123"/></rdf:RDF>';
    const bytes = new TextEncoder().encode('%PDF-1.7\n'
      + (source === "xmp" ? '1 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n' + xml + '\nendstream\nendobj\n' : "")
      + (source === "info" ? '2 0 obj\n<< /Creator (PDF QA App) /Author (PDF QA Person) /Producer (PDF QA Writer) >>\nendobj\ntrailer << /Info 2 0 R >>\n' : "")
      + '3 0 obj\n<< /Type /Catalog' + (source === "xmp" ? ' /Metadata 1 0 R' : '') + ' >>\nendobj\ntrailer << /Root 3 0 R >>\n%%EOF');
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const args = ["-j", "-Creator", "-CreatorTool", "-Author", "-Producer", "input.pdf"];
    const expected: Record<string, string | number> = { SourceFile: "input.pdf", ...(source === "xmp"
      ? { Creator: "QA — Šampūnas & metadata", CreatorTool: 123 }
      : source === "info" ? { Creator: "PDF QA App", Author: "PDF QA Person", Producer: "PDF QA Writer" } : {}) };
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [expected]);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), [expected]);
    const edited = await invoke(["-Comment=New comment", "-o", "edited.pdf", "input.pdf"], fs);
    assert.equal(edited.exitCode, 0, edited.stderr);
    const updated = await readFuseFile(fs, "/edited.pdf");
    assert.deepEqual(updated.subarray(0, bytes.length), bytes);
    const appended = decoder.decode(updated.subarray(bytes.length));
    if (source !== "info") {
      assert.ok(!appended.includes("/Creator "));
      assert.ok(!appended.includes("/Author "));
      assert.ok(!appended.includes("/CreatorTool "));
    }
    const after = JSON.parse(evalSyncExiftool(undefined, args, () => updated)!)[0];
    assert.equal(after.Creator, expected.Creator);
    assert.equal(after.Author, expected.Author);
    assert.equal(after.CreatorTool, expected.CreatorTool);
  }
});

for (const creator of ["veraPDF Consortium", "QA — Šampūnas &amp; metadata"]) {
test(`PDF Info dates and XMP identity win collisions: ${creator}`, async () => {
  const fixture = await readFile(new URL("./fixtures/verapdf-rdf-attributes.pdf", import.meta.url));
  const offset = fixture.indexOf("veraPDF Consortium");
  const source = Buffer.concat([fixture.subarray(0, offset), Buffer.from(creator), fixture.subarray(offset + "veraPDF Consortium".length)]);
  const bytes = Buffer.concat([source, Buffer.from('\n99 0 obj\n<< /Creator (InfoMaker) /Author (InfoAuthor) /Producer (InfoProducer) /CreationDate (D:20200102030405Z) /ModDate (D:20210203040506Z) >>\nendobj\ntrailer << /Info 99 0 R >>\n%%EOF')]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/both.pdf", bytes);
  const tags = ["Creator", "Producer", "CreateDate", "ModifyDate", "Author"];
  const expected = { SourceFile: "both.pdf", Creator: creator.replace("&amp;", "&"), Producer: "veraPDF Test Builder 1.0 ", CreateDate: "2020:01:02 03:04:05Z", ModifyDate: "2021:02:03 04:05:06Z", Author: "InfoAuthor" };
  const typed = createExiftoolArguments({ files: ["both.pdf"], format: "json", tags }, { signal: new AbortController().signal });
  for (const args of [["-j", ...tags.map(tag => "-" + tag), "both.pdf"], typed.args]) {
    const result = await invoke(args, fs, args === typed.args ? typed : undefined);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [expected]);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), [expected]);
  }
  for (const duplicates of [false, true]) {
    const args = [...(duplicates ? ["-a"] : []), "-G1", "-s", ...tags.map(tag => "-" + tag), "both.pdf"];
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split("\n").map(line => line.split(": ").map(part => part.trim())), [
      ["[XMP-dc]        Creator", expected.Creator],
      ...(duplicates ? [["[PDF]           Creator", "InfoMaker"]] : []),
      ["[XMP-pdf]       Producer", expected.Producer.trimEnd()],
      ...(duplicates ? [["[PDF]           Producer", "InfoProducer"]] : []),
      ...(duplicates ? [["[XMP-xmp]       CreateDate", "2016:02:01 13:19:21+01:00"]] : []),
      ["[PDF]           CreateDate", expected.CreateDate],
      ...(duplicates ? [["[XMP-xmp]       ModifyDate", "2016:02:01 13:19:21+01:00"]] : []),
      ["[PDF]           ModifyDate", expected.ModifyDate],
      ["[PDF]           Author", expected.Author],
    ]);
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
    const typedText = createExiftoolArguments({ files: ["both.pdf"], format: "text", style: "short", groupFamily: 1, duplicates, tags }, { signal: new AbortController().signal });
    assert.deepEqual(await invoke(typedText.args, fs, typedText), result);
  }
  assert.deepEqual(await readFuseFile(fs, "/both.pdf"), new Uint8Array(bytes));
});
}

test("PDF XMP date rendering retains timezone, precision and malformed values", async () => {
  for (const [value, expected] of [
    ["2025-02-08T20:53:52.123Z", "2025:02:08 20:53:52.123Z"],
    ["2025-02-08T20:53:52+05:30", "2025:02:08 20:53:52+05:30"],
    ["2025-02-08T20:53:52", "2025:02:08 20:53:52"],
    ["2025-02-08", "2025:02:08"],
    ["not-a-date", "not-a-date"],
    ["2025-02-08Tbad", "2025-02-08Tbad"],
  ]) {
    const bytes = new TextEncoder().encode(`%PDF-1.7\n1 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreateDate="${value}" xmp:ModifyDate="${value}"/></rdf:RDF>\nendstream\nendobj\n%%EOF`);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    for (const numeric of [[], ["-n"]]) {
      const result = await invoke(["-j", ...numeric, "-CreateDate", "-ModifyDate", "input.pdf"], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.pdf", CreateDate: expected, ModifyDate: expected }]);
    }
  }
});

test("PDF XMP resolves namespaces and entities without importing nested history", async () => {
  const { deflateSync } = await import("node:zlib");
  for (const compressed of [false, true]) {
    for (const attributes of [false, true]) {
      const properties = attributes
        ? 'p:Producer="Café &amp; Co&#32;" m:CreatorTool="Builder" m:CreateDate="2016-02-01T13:19:21+01:00"'
        : '';
      const children = attributes ? '' : '<p:Producer><![CDATA[Café & Co ]]></p:Producer><m:CreatorTool>Builder</m:CreatorTool><m:CreateDate>2016-02-01T13:19:21+01:00</m:CreateDate>';
      const xml = `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:p="http://ns.adobe.com/pdf/1.3/" xmlns:m="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <r:Description xmlns:h="urn:history"><h:Versions><r:Seq><r:li><r:Description m:CreatorTool="Old" m:ModifyDate="old"/></r:li></r:Seq></h:Versions></r:Description>
        <r:Description ${properties}>${children}<dc:title><r:Alt><r:li> XMP title </r:li></r:Alt></dc:title><dc:creator><r:Seq><r:li>XMP author</r:li></r:Seq></dc:creator></r:Description>
        <r:Description xmlns:m="urn:wrong" m:ModifyDate="wrong"><m:ModifyDate>wrong</m:ModifyDate></r:Description>
      </r:RDF>`;
      const stream = compressed ? deflateSync(new TextEncoder().encode(xml)) : new TextEncoder().encode(xml);
      const bytes = new Uint8Array(Buffer.concat([
        Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Title (Info title) /Author (Info author) >>\nendobj\n2 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${stream.length}${compressed ? " /Filter /FlateDecode" : ""} >>\nstream\n`),
        stream, Buffer.from('\nendstream\nendobj\n3 0 obj << /Type /Catalog /Metadata 2 0 R >> endobj\ntrailer << /Root 3 0 R /Info 1 0 R >>\n%%EOF'),
      ]));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/namespaces.pdf", bytes);
      const args = ["-j", "-Producer", "-Creator", "-Title", "-Author", "-CreateDate", "-ModifyDate", "namespaces.pdf"];
      const result = await invoke(args, fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "namespaces.pdf", Producer: "Café & Co ", Creator: "XMP author", Title: " XMP title ", Author: "Info author", CreateDate: "2016:02:01 13:19:21+01:00" }]);
      const edited = await invoke(["-overwrite_original", "-Comment=New comment", "namespaces.pdf"], fs);
      assert.equal(edited.exitCode, 0, edited.stderr);
      const updated = await readFuseFile(fs, "/namespaces.pdf");
      assert.deepEqual(updated.subarray(0, bytes.length), bytes);
    }
  }
});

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

for (const file of ["input.pdf", "input.bin"]) {
  for (const format of ["json", "short", "grouped"] as const) {
    test(`PDF file metadata agrees across command, typed and sync reads: ${file}, ${format}`, async () => {
      const bytes = createTwoPagePdfBytes();
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/" + file, bytes);
      const tags = ["FileType", "MIMEType", "FileTypeExtension", "PDFVersion", "PageCount"];
      const typed = createExiftoolArguments({
        files: [file], tags, format: format === "json" ? "json" : "text",
        ...(format !== "json" ? { style: "short" } : {}),
        ...(format === "grouped" ? { groupFamily: 1 } : {}),
      }, { signal: new AbortController().signal });
      const args = [
        ...(format === "json" ? ["-j"] : format === "short" ? ["-s"] : ["-G1", "-s"]),
        ...tags.map(tag => "-" + tag), file,
      ];
      for (const carrier of [undefined, typed]) {
        const argv = carrier?.args ?? args;
        const result = await invoke(argv, fs, carrier);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        if (format === "json") {
          assert.deepEqual(JSON.parse(result.stdout), [{
            SourceFile: file, FileType: "PDF", MIMEType: "application/pdf",
            FileTypeExtension: "pdf", PDFVersion: 1.7, PageCount: 2,
          }]);
        } else {
          assert.deepEqual(result.stdout.trimEnd().split("\n").map(line => line.split(": ").map(part => part.trim())), [
            [format === "grouped" ? "[File]          FileType" : "FileType", "PDF"],
            [format === "grouped" ? "[File]          MIMEType" : "MIMEType", "application/pdf"],
            [format === "grouped" ? "[File]          FileTypeExtension" : "FileTypeExtension", "pdf"],
            [format === "grouped" ? "[PDF]           PDFVersion" : "PDFVersion", "1.7"],
            [format === "grouped" ? "[PDF]           PageCount" : "PageCount", "2"],
          ]);
        }
        assert.equal(evalSyncExiftool(undefined, argv, () => bytes), result.stdout);
        assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(({name, type}) => ({name: new TextDecoder().decode(name), type})), [{ name: file, type: "file" }]);
      }
    });
  }
}

test("exiftool selected JSON prefers PDFVersion metadata over the PDF header", async () => {
  const fixture = await readFile(new URL("../../pdf-ast/src/fixtures/pdfbox-6077-example.pdf", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/example.pdf", fixture);
  const result = await invoke(["-j", "-s", "-n", "-PDFVersion", "example.pdf"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "example.pdf", PDFVersion: 1.4 }]);
});

for (const [info, xmp, expected] of [
  ["/PDFVersion (1.4)", "1.5", 1.5],
  ["/PDFVersion <312e34>", "1.5", 1.5],
  ["", "1.5", 1.5],
  ["", "", 1.7],
] as const) {
  test(`exiftool PDFVersion precedence: Info ${info}, XMP ${xmp}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pdf = decoder.decode(createTwoPagePdfBytes())
      .replace("/Type /Catalog", xmp ? "/Type /Catalog /Metadata 6 0 R" : "/Type /Catalog")
      .replace("/Title (Original Financial Report)", info)
      + (xmp ? `\n6 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:PDFVersion>${xmp}</pdf:PDFVersion></rdf:Description></rdf:RDF>\nendstream\nendobj` : "");
    await writeFuseFile(fs, "/version.pdf", new TextEncoder().encode(pdf));
    const result = await invoke(["-j", "-s", "-n", "-PDFVersion", "version.pdf"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "version.pdf", PDFVersion: expected }]);
  });
}

for (const [header, catalog, info, xmp, expected] of [
  ["2.0", "1.6", "", "", "1.6"],
  ["2.0", "", "", "", "2.0"],
  ["2.0", "1.7", "", "", "1.7"],
  ["2.0", "2.0", "", "", "2.0"],
  ["1.7", "2.0", "", "", "2.0"],
  ["2.0", "1.6", "1.4", "", "1.6"],
  ["2.0", "1.6", "", "1.5", "1.6"],
  ["2.0", "", "1.4", "", "2.0"],
  ["2.0", "", "", "1.5", "1.5"],
] as const) {
  test(`PDFVersion sources: ${[header, catalog, info, xmp].join(",")}`, async () => {
    const bytes = new TextEncoder().encode(`%PDF-${header}
1 0 obj << /Type /Catalog ${catalog ? `/Version /${catalog}` : ""} /Metadata 6 0 R >> endobj
2 0 obj << ${info ? `/PDFVersion (${info})` : ""} >> endobj
6 0 obj << /Type /Metadata /Subtype /XML >> stream
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" pdf:PDFVersion="${xmp}"/></rdf:RDF>
endstream
endobj
trailer << /Root 1 0 R /Info 2 0 R >>
%%EOF`);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/version.pdf", bytes);
    for (const duplicates of [false, true]) {
      const typed = createExiftoolArguments({ files: ["version.pdf"], tags: ["PDFVersion"], format: "text", style: "short", groupFamily: 1, duplicates }, { signal: new AbortController().signal });
      const rows = duplicates ? [
        ["[PDF]           PDFVersion", header],
        ...(xmp ? [["[XMP-pdf]       PDFVersion", xmp]] : []),
        ...(info ? [["[PDF]           PDFVersion", info]] : []),
        ...(catalog ? [["[PDF]           PDFVersion", catalog]] : []),
      ] : [[`${!catalog && xmp ? "[XMP-pdf]      " : "[PDF]          "} PDFVersion`, expected]];
      for (const args of [["-G1", "-s", ...(duplicates ? ["-a"] : []), "-PDFVersion", "version.pdf"], typed.args]) {
        const result = await invoke(args, fs, args === typed.args ? typed : undefined);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.stdout.trimEnd().split("\n").map(line => line.split(": ").map(part => part.trim())), rows);
        assert.equal(evalSyncExiftool(undefined, args, () => bytes), result.stdout);
      }
    }
  });
}

// veraPDF corpus bb75f4f0073d9350dfd058c0162a367e6fadf25e:
// PDF_UA-2/8.4 Text representation for content/8.4.4 Declaring natural language/8.4.4-t02-pass-j.pdf.
test("PDFVersion reads the corpus Catalog and ignores superseded or nested versions", async () => {
  const original = await readFile(new URL("./fixtures/verapdf-catalog-version.pdf", import.meta.url));
  for (const [suffix, expected] of [
    ["", "2.0\n1.6\n"],
    ["\n1 0 obj << /Type /Catalog /Version /1.7 >> endobj", "2.0\n1.7\n"],
    ["\n1 0 obj << /Type /Catalog /Other << /Version /1.3 >> >> endobj", "2.0\n"],
    ["\n9 1 obj << /Type /Catalog /Ver#73ion /1.5 >> endobj\ntrailer << /Root 9 1 R >>", "2.0\n1.5\n"],
    ["\n9 0 obj << /Type /Catalog /Version /1.3 >> endobj", "2.0\n1.6\n"],
  ]) {
    const bytes = Buffer.concat([original, Buffer.from(suffix!)]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/version.pdf", bytes);
    const args = ["-a", "-s3", "-PDFVersion", "version.pdf"];
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), expected);
  }
});

test("exiftool reads and writes PDF metadata, PageCount, and JSON", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/report.pdf", createTwoPagePdfBytes());

  const g1Res = await invoke(["-G1", "report.pdf"], fs);
  assert.equal(g1Res.exitCode, 0, g1Res.stderr);
  assert.match(g1Res.stdout, /^\[PDF\]\s+Title\s+: Original Financial Report$/m);

  const readRes = await invoke(["-j", "report.pdf"], fs);
  assert.equal(readRes.exitCode, 0, readRes.stderr);
  const parsed = JSON.parse(readRes.stdout);
  assert.equal(parsed[0].Title, "Original Financial Report");
  assert.equal(parsed[0].Author, "Risk Team");
  assert.equal(parsed[0].Subject, "Q3 Audit");
  assert.equal(parsed[0].PageCount, 2);

  const writeRes = await invoke(
    ["-overwrite_original", "-Title=Updated 2026 Audit", "-Author=Compliance Officer", "-Keywords+=verified", "report.pdf"],
    fs
  );
  assert.equal(writeRes.exitCode, 0, writeRes.stderr);
  assert.match(writeRes.stdout, /1 image files updated/);

  const verifyRes = await invoke(["-Title", "-Author", "-Keywords", "-s3", "report.pdf"], fs);
  assert.equal(verifyRes.exitCode, 0, verifyRes.stderr);
  assert.equal(
    verifyRes.stdout,
    "Updated 2026 Audit\nCompliance Officer\nfinance, audit, verified\n"
  );

  const updatedBytes = await readFuseFile(fs, "/report.pdf");
  const updatedText = new TextDecoder("latin1").decode(updatedBytes);
  const xrefLineMatch = /\n(\d{10}) 00000 n /.exec(updatedText);
  assert.ok(xrefLineMatch);
  const exactOffset = Number(xrefLineMatch[1]);
  const sliceAtOffset = new TextDecoder("latin1").decode(updatedBytes.slice(exactOffset, exactOffset + 12));
  assert.match(sliceAtOffset, /^\d+ 0 obj\n/);
});

test("exiftool extracts nested-parenthesis strings, pre-Type /Count, and XMP packet tags", async () => {
  const fs = createMemoryFuseFileSystem();
  const complexPdf = `%PDF-1.6
1 0 obj
<< /Type /Catalog /Pages 2 0 R /Metadata 6 0 R >>
endobj
2 0 obj
<< /Count 5 /Kids [3 0 R] /Type /Pages >>
endobj
3 0 obj
<< /Count 2 /Kids [] /Type /Pages >>
endobj
5 0 obj
<< /Title (Quarterly Report (2026 Q3/Q4) Final) /Author <FEFF004100640061> >>
endobj
6 0 obj
<< /Type /Metadata /Subtype /XML /Length 210 >>
stream
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><pdf:Keywords>xmp-key, cosmos</pdf:Keywords><xmp:CreatorTool>Illustrator Pro</xmp:CreatorTool></rdf:Description></rdf:RDF></x:xmpmeta>
endstream
endobj
trailer
<< /Size 7 /Root 1 0 R /Info 5 0 R >>
%%EOF`;
  await writeFuseFile(fs, "/complex.pdf", new TextEncoder().encode(complexPdf));
  const res = await invoke(["-j", "complex.pdf"], fs);
  assert.equal(res.exitCode, 0, res.stderr);
  const meta = JSON.parse(res.stdout)[0];
  assert.equal(meta.PageCount, 5);
  assert.equal(meta.Title, "Quarterly Report (2026 Q3/Q4) Final");
  assert.equal(meta.Author, "Ada");
  assert.equal(meta.Keywords, "xmp-key, cosmos");
  assert.equal(meta.CreatorTool, "Illustrator Pro");
  assert.equal(meta.Creator, undefined);
});

test("exiftool handles UTF-16BE Unicode metadata writes (pdf-lib #1291), ASN.1 PDF dates (pypdf #3892), and FlateDecode XMP streams (pypdf #3940)", async () => {
  const { deflateSync } = await import("node:zlib");
  const fs = createMemoryFuseFileSystem();

  const xmpXml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Compressed XMP Summary</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const compressedXmp = deflateSync(new TextEncoder().encode(xmpXml));

  const header = new TextEncoder().encode(
    `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 6 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n5 0 obj\n<< /CreationDate (D:20250315143000+02'00') /ModDate (D:20250316091500Z) >>\nendobj\n6 0 obj\n<< /Type /Metadata /Subtype /XML /Filter /FlateDecode /Length ${compressedXmp.length} >>\nstream\n`
  );
  const footer = new TextEncoder().encode(
    `\nendstream\nendobj\ntrailer\n<< /Size 7 /Root 1 0 R /Info 5 0 R >>\n%%EOF\n`
  );
  const pdfBytes = new Uint8Array(header.length + compressedXmp.length + footer.length);
  pdfBytes.set(header, 0);
  pdfBytes.set(compressedXmp, header.length);
  pdfBytes.set(footer, header.length + compressedXmp.length);

  await writeFuseFile(fs, "/unicode-xmp.pdf", pdfBytes);

  const readRes = await invoke(["-j", "unicode-xmp.pdf"], fs);
  assert.equal(readRes.exitCode, 0, readRes.stderr);
  const meta = JSON.parse(readRes.stdout)[0];
  assert.equal(meta.Description, "Compressed XMP Summary");
  assert.equal(meta.CreateDate, "2025:03:15 14:30:00+02:00");
  assert.equal(meta.ModifyDate, "2025:03:16 09:15:00Z");

  // XMP writes are refused; exercise Unicode Info encoding on a PDF without XMP.
  const plain = createTwoPagePdfBytes();
  await writeFuseFile(fs, "/unicode-info.pdf", plain);
  const writeRes = await invoke(
    ["-overwrite_original", "-Title=Café — Étude №1", "-Author=Łukasz Żółć", "unicode-info.pdf"],
    fs
  );
  assert.equal(writeRes.exitCode, 0, writeRes.stderr);

  const verifyRes = await invoke(["-j", "unicode-info.pdf"], fs);
  assert.equal(verifyRes.exitCode, 0, verifyRes.stderr);
  const updatedMeta = JSON.parse(verifyRes.stdout)[0];
  assert.equal(updatedMeta.Title, "Café — Étude №1");
  assert.equal(updatedMeta.Author, "Łukasz Żółć");

  const rawUpdated = new TextDecoder("latin1").decode(await readFuseFile(fs, "/unicode-info.pdf"));
  assert.match(rawUpdated, /\/Title <FEFF/i);
});

test("PDF exiftool deleting a tag does not resurrect it from earlier revision (issue 1036)", async () => {
  const fs = createMemoryFuseFileSystem();
  const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
  await writeFuseFile(fs, "/del-test.pdf", pdfBytes);

  await invoke(["-overwrite_original", "-Title=Original Title", "-Author=Café", "del-test.pdf"], fs);
  await invoke(["-overwrite_original", "-Title=", "del-test.pdf"], fs);
  const readRes = await invoke(["-j", "del-test.pdf"], fs);
  assert.equal(readRes.exitCode, 0, readRes.stderr);
  const meta = JSON.parse(readRes.stdout)[0];
  assert.equal(meta.Title, undefined);
  assert.equal(meta.Author, "Café");
});


test("PDF system extension is detected independently of the operand suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = createTwoPagePdfBytes();
  await writeFuseFile(fs, "/document.bin", bytes);
  const result = await invoke(["-s3", "-n", "-FileTypeExtension", "-FileSize", "document.bin"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `PDF\n${bytes.length}\n`);
});

test("PDF JSON follows scalar serialization for text tags", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/text.pdf", createTwoPagePdfBytes());
  const values = {Title:"1984", Author:"true", Subject:"null", Creator:"123", Producer:"false"};
  const write = await invoke([...Object.entries(values).map(([name,value]) => "-" + name + "=" + value), "-overwrite_original", "text.pdf"], fs);
  assert.equal(write.exitCode, 0, write.stderr);
  const read = await invoke(["-j", "text.pdf"], fs);
  assert.equal(read.exitCode, 0, read.stderr);
  const tags = JSON.parse(read.stdout)[0];
  assert.deepEqual(Object.fromEntries(Object.keys(values).map(name => [name, tags[name]])), { Title: 1984, Author: true, Subject: "null", Creator: 123, Producer: false });
  assert.equal(tags.PageCount, 2);
});

test("encrypted PDF reads hide ciphertext and authenticated writes preserve encryption", async () => {
  const bytes = new Uint8Array(await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-issue17069.pdf", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/encrypted.pdf", bytes);
  const read = await invoke(["-j", "-Author", "encrypted.pdf"], fs);
  assert.equal(read.exitCode, 0, read.stderr);
  assert.ok(!read.stdout.includes('"Author"'));
  const result = await invoke(["-Author=Changed", "encrypted.pdf"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.deepEqual(await readFuseFile(fs, "/encrypted.pdf_original"), bytes);
  const document = parseCosDocument(await readFuseFile(fs, "/encrypted.pdf"));
  assert.ok(document.encryption);
  assert.equal(document.encryption.revision, 4);
  const author = dictGet(document.resolveDict(document.infoRef)!, "Author")!;
  assert.equal(author.kind === "string" ? decodePdfString(author) : undefined, "Changed");
});

test("PDF encryption names are decoded and ordinary metadata text remains readable", async () => {
  const fs = createMemoryFuseFileSystem();
  const plain = new TextDecoder().decode(createTwoPagePdfBytes());
  for (const entry of ["/Encrypt 7 0 R", "/Encr#79pt 7 0 R"]) {
    await writeFuseFile(fs, "/test.pdf", new TextEncoder().encode(plain.replace("/Size 6", entry + " /Size 6")));
    const result = await invoke(["-j", "test.pdf"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const tags = JSON.parse(result.stdout)[0];
    assert.equal(tags.PageCount, undefined);
    assert.equal(tags.Title, undefined);
  }
  await writeFuseFile(fs, "/test.pdf", new TextEncoder().encode(plain
    .replace("Original Financial Report", "Literal /Encrypt (nested) text")
    .replace("/Author (Risk Team)", "/Author <456e6372797074>")
    .replace("trailer", "% /Encrypt 7 0 R\n6 0 obj\n<< /Length 14 >>\nstream\n/Encrypt 7 0 R\nendstream\nendobj\ntrailer")));
  const result = await invoke(["-j", "test.pdf"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const tags = JSON.parse(result.stdout)[0];
  assert.equal(tags.Title, "Literal /Encrypt (nested) text");
  assert.equal(tags.Author, "Encrypt");
});

for (const [fixture, modifyDate] of [
  ["pdfjs-issue19484_1.pdf", "2025:02:13 11:52:24-06:00"],
  ["pdfjs-issue19484_2.pdf", "2025:02:13 12:30:19-06:00"],
]) {
  test(`protected PDF hides document tags but retains readable XMP dates: ${fixture}`, async () => {
    const bytes = await readFile(new URL(`../../pdf-ast/src/fixtures/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/protected.pdf", bytes);
    for (const numeric of [[], ["-n"]]) {
      const result = await invoke(["-j", "-s", ...numeric, "-PageCount", "-Creator", "-CreateDate", "-ModifyDate", "protected.pdf"], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{
        SourceFile: "protected.pdf",
        CreateDate: "2025:02:08 20:53:52-06:00",
        ModifyDate: modifyDate,
      }]);
    }
  });
}

test("XMP-only PDF dates match ExifTool through command, typed and sync APIs", async () => {
  const bytes = await readFile(new URL("fixtures/xmp-date-elements.pdf", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/elements.pdf", bytes);
  const expected = [{
    SourceFile: "elements.pdf",
    CreateDate: "2016:02:01 13:19:21+01:00",
    ModifyDate: "2016:02:01 13:19:21+01:00",
  }];
  for (const numeric of [false, true]) {
    const argv = createExiftoolArguments({
      files: ["elements.pdf"], tags: ["CreateDate", "ModifyDate"], format: "json", numeric,
    }, { signal: new AbortController().signal });
    for (const args of [argv, ["-j", ...(numeric ? ["-n"] : []), "-CreateDate", "-ModifyDate", "elements.pdf"]]) {
      const result = await invoke(Array.isArray(args) ? args : args.args, fs, Array.isArray(args) ? undefined : args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    }
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, argv.args, () => bytes)!), expected);
  }
  assert.ok(bytes.equals(await readFuseFile(fs, "/elements.pdf")));
});

for (const [raw, expected] of [
  ["2025-02-08T20:53:52.125-06:30", "2025:02:08 20:53:52.125-06:30"],
  ["2025-02-08T20:53:52Z", "2025:02:08 20:53:52Z"],
  ["2025-02-08T20:53:52", "2025:02:08 20:53:52"],
  ["2025-02-08T20:53+01:30", "2025:02:08 20:53+01:30"],
  ["2025-02-08", "2025:02:08"],
  ["2025-02", "2025:02"],
  ["2025", "2025"],
  ["not a date", "not a date"],
  ["2025-02-08Tbroken", "2025-02-08Tbroken"],
]) {
  test(`XMP PDF date rendering preserves precision and offset: ${raw}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pdf = decoder.decode(createTwoPagePdfBytes())
      .replace("/Type /Catalog", "/Type /Catalog /Metadata 10 0 R")
      .replace("/Title (Original Financial Report)", "/CreationDate (D:20240315143000+02'00')")
      + `\n10 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><rdf:Description><xmp:CreateDate>${raw}</xmp:CreateDate><xmp:ModifyDate>${raw}</xmp:ModifyDate></rdf:Description></rdf:RDF>\nendstream\nendobj`;
    await writeFuseFile(fs, "/dates.pdf", new TextEncoder().encode(pdf));
    const result = await invoke(["-j", "-n", "-CreateDate", "-ModifyDate", "dates.pdf"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{
      SourceFile: "dates.pdf", CreateDate: "2024:03:15 14:30:00+02:00", ModifyDate: expected === "2025" ? 2025 : expected,
    }]);
  });
}
