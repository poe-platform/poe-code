import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const sentence = "This is a simple file created with Word 97-SR2.";
const fixtures = ["simple.doc", "Word6.doc", "word2.doc"].map(name => ({ name,
  bytes: new Uint8Array(readFileSync(new URL(`./fixtures/legacy-word/${name}`, import.meta.url))) }));

for (const route of ["command", "async", "sync"] as const)
  for (const { name, bytes } of fixtures)
    for (const format of ["docx", "pdf", "txt", "cat"])
      for (const existing of [false, true]) it(`${route} handles binary Word ${name} to ${format}, existing=${existing}`, async () => {
        const files = new Map<string, Uint8Array>([[`/${name}`, bytes.slice()]]), output = `/${name.slice(0, -4)}.${format}`;
        if (existing) files.set(output, encoder.encode("KEEP"));
        const before = new Map([...files].map(([path, value]) => [path, value.slice()]));
        const args = format === "cat" ? ["--cat", `/${name}`] : ["--headless", "--convert-to", format, "--outdir", "/", `/${name}`];
        let result;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          for (const [path, value] of files) await writeFuseFile(fs, path, value);
          let stdout = "", stderr = "";
          result = { ...await createSofficeCommand().execute({
            command: "soffice", ...createCommandArguments(args), fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: toByteSource(""),
            stdout: { async write(chunk) { stdout += decoder.decode(chunk); } },
            stderr: { async write(chunk) { stderr += decoder.decode(chunk); } }
          }), stdout, stderr };
          files.clear();
          for (const entry of await readFuseDirectory(fs, "/")) {
            const path = "/" + decoder.decode(entry.name);
            files.set(path, await readFuseFile(fs, path));
          }
        } else result = await (route === "async" ? runSofficeCli : runSofficeCliSync)(args, files);
        if (name === "simple.doc" && route !== "sync" && ["txt", "pdf", "docx"].includes(format)) {
          assert.equal(result.exitCode, 0, result.stderr);
          const converted = files.get(output)!;
          if (format === "docx") {
            const xml = decoder.decode(readZipArchiveEntries(converted).get("word/document.xml"));
            parseXml(xml); assert.ok(xml.includes(sentence), xml);
          } else assert.equal((format === "pdf" ? PdfDocument.load(converted).extractText() : decoder.decode(converted)).trim(), sentence);
          assert.deepEqual(files.get(`/${name}`), bytes);
          return;
        }
        assert.equal(result.exitCode, 1, result.stderr);
        assert.ok(result.stderr.includes("Unsupported binary Word"), result.stderr);
        assert.equal(result.stdout, "");
        assert.deepEqual(files, before);
      });

for (const name of ["input", "input.txt", "input.md", "input.html", "input.rtf", "input.docx"])
  it(`detects binary Word bytes independent of the filename ${name}`, async () => {
    const fs = createMemoryFuseFileSystem(), bytes = fixtures[1]!.bytes;
    await writeFuseFile(fs, `/${name}`, bytes);
    await writeFuseFile(fs, "/input.pdf", encoder.encode("KEEP"));
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", ...createCommandArguments(["--convert-to", "pdf", `/${name}`]), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("Conversion must not report success"); } },
      stderr: { async write(chunk) { stderr += decoder.decode(chunk); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Unsupported binary Word"), stderr);
    assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
    assert.equal(decoder.decode(await readFuseFile(fs, "/input.pdf")), "KEEP");
  });

for (const [extension, text] of [["txt", sentence], ["md", `# ${sentence}`], ["html", `<p>${sentence}</p>`], ["rtf", `{\\rtf1 ${sentence}}`]] as const)
  it(`converts the native Word body from supported ${extension} to well-formed DOCX and back`, async () => {
    const fs = createMemoryFuseFileSystem(), bytes = encoder.encode(text);
    await writeFuseFile(fs, `/control.${extension}`, bytes);
    for (const [from, to] of [[extension, "docx"], ["docx", "txt"]] as const) {
      const result = await createSofficeCommand().execute({
        command: "soffice", ...createCommandArguments(["--convert-to", to, `/control.${from}`]), fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(chunk) { assert.fail(decoder.decode(chunk)); } }
      });
      assert.equal(result.exitCode, 0);
      if (to === "docx") {
        const entries = readZipArchiveEntries(await readFuseFile(fs, "/control.docx"));
        for (const [name, value] of entries) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decoder.decode(value));
        assert.ok(decoder.decode(entries.get("word/document.xml")).includes(sentence));
        assert.deepEqual(await readFuseFile(fs, `/control.${extension}`), bytes);
      }
    }
    assert.equal(decoder.decode(await readFuseFile(fs, "/control.txt")).trim(), sentence);
  });

for (const run of [runSofficeCli, runSofficeCliSync]) for (const prefix of ["\u06e5-", "\u0725-"])
  it(`${run.name} preserves Unicode text sharing a legacy Word prefix ${prefix}`, async () => {
    const text = prefix + sentence, files = new Map([["/input.txt", encoder.encode(text)]]);
    const result = await run(["--convert-to", "docx", "/input.txt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const xml = decoder.decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"));
    parseXml(xml);
    assert.ok(xml.includes(text));
  });
