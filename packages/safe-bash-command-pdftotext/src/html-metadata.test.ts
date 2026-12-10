import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, PdfRetainedDocument, cosArray, cosDict, cosName, cosString, dictDelete, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) {
  for (const [creationDate, modificationDate, expectedDate] of [
    ["D:20200102030405Z", "D:20250102030405Z", "2025-01-02T03:04:05+00:00"],
    ["D:20240229123456Z", undefined, "2024-02-29T12:34:56+00:00"],
    [undefined, "D:20250102030405Z", "2025-01-02T03:04:05+00:00"],
    [undefined, undefined, undefined]
  ]) {
    for (const mode of [["-noframes"], ["-s", "-noframes"], ["-c", "-noframes"], ["-stdout"], ["-stdout", "-f", "2", "-l", "2"], [], ["-c"]]) {
      test(`HTML preserves metadata and numeric page destinations (${route}, ${mode.join(" ")}, creation=${creationDate}, modification=${modificationDate})`, async t => {
        const doc = PdfDocument.create();
        doc.addPage().drawText("First page", { x: 20, y: 100 });
        const page = doc.addPage(); page.drawText("Second page", { x: 20, y: 100 });
        doc.setMetadata({ title: "Two Pager", author: 'Ann & "Co" <team>', keywords: "k1, k2", subject: "Subj" });
        const info = doc.cos.resolveDict(doc.cos.infoRef)!;
        for (const [key, value] of [["CreationDate", creationDate], ["ModDate", modificationDate]] as const) {
          if (value === undefined) dictDelete(info, key);
          else dictSet(info, key, cosString(value));
        }
        const outline = doc.cos.allocateObject(cosDict({ Title: cosString("Second"), Dest: cosArray([page.ref, cosName("Fit")]) }));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: outline, Last: outline }));
        const input = doc.save(), files = new Map([["/two.pdf", input]]);
        const args = ["-i", "-q", ...mode, "/two.pdf", "/two.html"];
        const splitPages = mode.length === 1 && mode[0] === "-c";
        const outputs = splitPages ? ["/two-1.html", "/two-2.html"] : [mode.length ? "/two.html" : "/twos.html"];
        let html: string;
        if (route === "retained") {
          t.mock.method(PdfRetainedDocument.prototype, "info", async () => { throw new Error("whole metadata map forbidden"); });
          const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/two.pdf", input);
          const carrier = createCommandArguments(args), stdout: Uint8Array[] = [];
          const result = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
          });
          assert.equal(result.exitCode, 0);
          html = mode.includes("-stdout") ? Buffer.concat(stdout).toString() : (await Promise.all(outputs.map(async path => new TextDecoder().decode(await readFuseFile(fs, path))))).join("\n");
          if (!mode.length) assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/two_ind.html")).includes('href="twos.html#2"'));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          html = mode.includes("-stdout") ? result.stdout : outputs.map(path => new TextDecoder().decode(files.get(path))).join("\n");
          if (!mode.length) assert.ok(new TextDecoder().decode(files.get("/two_ind.html")).includes('href="twos.html#2"'));
        }
        for (const tag of [
          '<title>Two Pager</title>',
          '<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>',
          '<meta name="generator" content="pdftohtml 0.36"/>',
          '<meta name="author" content="Ann &amp; &quot;Co&quot; &lt;team&gt;"/>',
          '<meta name="keywords" content="k1, k2"/>',
          ...(expectedDate ? [`<meta name="date" content="${expectedDate}"/>`] : []),
          '<meta name="subject" content="Subj"/>',
          '<a name=2></a>', ...(splitPages ? [] : ['<a href="#2">Second</a>'])
        ]) assert.ok(html.includes(tag), `Missing ${tag}\n${html}`);
        assert.equal(html.includes('<meta name="date"'), expectedDate !== undefined);
        assert.equal(html.includes('<a name=1></a>'), !mode.includes("-f"));
        assert.ok(html.indexOf('<a name=2></a>') < html.indexOf("Second page"));
        // Existing annotation fragments and previously shared #pageN links still resolve.
        assert.ok(html.includes('id="page2"'));
      });
    }
  }
}

for (const [date, expected] of [
  ["D:20240229123456+05'30'", "2024-02-29T12:34:56+05:30"],
  ["D:20240229123456-08'00'", "2024-02-29T12:34:56-08:00"],
  ["D:2024", "2024-01-01T00:00:00+00:00"],
  ["invalid", ""], ["", ""]
]) test(`HTML metadata formats PDF date ${date} and omits absent fields`, () => {
  const doc = PdfDocument.create(); doc.addPage(); doc.setMetadata({ title: "Date" });
  dictSet(doc.cos.resolveDict(doc.cos.infoRef)!, "CreationDate", cosString(date!));
  const result = runPdftohtmlCliSync(["-i", "-stdout", "date.pdf"], new Map([["date.pdf", doc.save()]]));
  assert.equal(result.exitCode, 0, result.stderr);
  if (expected) assert.ok(result.stdout.includes(`<meta name="date" content="${expected}"/>`));
  else assert.ok(!result.stdout.includes('<meta name="date"'));
  for (const key of ["author", "subject", "keywords"]) assert.ok(!result.stdout.includes(`<meta name="${key}"`));
});
