import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { PdfDocument, cosArray, cosDict, cosString, cosStream, cosName, decodePdfString, dictGet, dictSet, serializeCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => import(new URL("../../pdf-ast/src/index.js", import.meta.url).href));

it.each(["plain", "page", "end", "duplicates", "missing", "stdin", "empty", "compress", "direct", "indirect", "odd", "existing-annots", "inline-page"])("embeds %s attachments without whole-file I/O", async mode => {
  const doc = PdfDocument.create(); doc.addPage(); doc.addPage();
  if (["direct", "indirect", "odd"].includes(mode)) {
    const names = cosArray(mode === "odd" ? [cosString("orphan")] : [cosString("existing"), cosDict({})]);
    const tree = cosDict({ Names: mode === "indirect" ? doc.cos.allocateObject(names) : names });
    const dictionary = cosDict({ EmbeddedFiles: mode === "indirect" ? doc.cos.allocateObject(tree) : tree });
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", mode === "indirect" ? doc.cos.allocateObject(dictionary) : dictionary);
  }
  if (mode === "existing-annots") dictSet(doc.getPage(0).pageDict, "Annots", doc.cos.allocateObject(cosArray([cosDict({ Contents: cosString("existing") })])));
  if (mode === "inline-page") {
    const pages = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Pages"))!;
    dictSet(pages, "Kids", cosArray([doc.getPage(0).pageDict]));
  }
  const input = mode === "inline-page" ? serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef, infoRef: doc.cos.infoRef }) : doc.save(), payload = new TextEncoder().encode("payload".repeat(10000));
  const operands = mode === "empty" ? [] : mode === "stdin" ? ["-"] : mode === "missing" ? ["missing", "data.bin"] : mode === "duplicates" ? ["data.bin", "data.bin"] : ["data.bin"];
  const args = ["in.pdf", "attach_files", ...operands, ...(mode === "page" || mode === "end" || mode === "existing-annots" || mode === "inline-page" ? ["to_page", mode === "end" ? "end" : "1"] : []), "output", "out.pdf", ...(mode === "compress" ? ["compress"] : [])];
  const files = new Map([["in.pdf", input], ["data.bin", payload], ["-", payload]]), expected = await runPdftkCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.bin", payload);
  const guarded = new Proxy(fs, { get(owner, key) { if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file I/O forbidden"); }; const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value; } });
  const carrier = createCommandArguments(args); let stderr = "";
  const result = await createPdftkCommand({ limits: { maxInputBytes: input.length + payload.length } }).execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal, stdin: (async function* () { yield payload; })(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode).toBe(expected.exitCode); expect(stderr).toBe(expected.stderr);
  const output = await readFuseFile(fs, "/out.pdf");
  if (mode === "direct" || mode === "indirect") {
    // The retained writer sorts existing keys and may inline the Names array.
    const updated = PdfDocument.load(output);
    const names = updated.cos.resolveDict(dictGet(updated.cos.resolveDict(updated.cos.rootRef)!, "Names"))!;
    const tree = updated.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = updated.cos.resolveArray(dictGet(tree, "Names"))!.items;
    expect(pairs).toHaveLength(4);
    expect(pairs[0]).toMatchObject({ kind: "string", bytes: cosString("data.bin").bytes });
    expect(pairs[2]).toMatchObject({ kind: "string", bytes: cosString("existing").bytes });
    expect(updated.cos.resolveDict(pairs[3])!.entries).toEqual([]);
    const unpacked = new Map([["out.pdf", output]]);
    expect((await runPdftkCli(["out.pdf", "unpack_files"], unpacked)).exitCode).toBe(0);
    expect(unpacked.get("data.bin")).toEqual(payload);
    expect(updated.pageCount).toBe(doc.pageCount);
    for (let i = 0; i < doc.pageCount; i++) expect(updated.getPage(i).getRawContentStream()).toEqual(doc.getPage(i).getRawContentStream());
  } else if (mode === "inline-page") {
    // Dictionary entry order is insignificant; compare the serialized page graph.
    const actual = PdfDocument.load(output), expected = PdfDocument.load(files.get("out.pdf")!);
    expect(actual.pageCount).toBe(expected.pageCount);
    expect(actual.getPage(0).getRawContentStream()).toEqual(expected.getPage(0).getRawContentStream());
    expect(actual.getPage(0).pageDict.entries.map(entry => [entry.key.decoded, JSON.stringify(entry.value, (key, value) => key === "span" ? undefined : value)]).sort()).toEqual(expected.getPage(0).pageDict.entries.map(entry => [entry.key.decoded, JSON.stringify(entry.value, (key, value) => key === "span" ? undefined : value)]).sort());
  } else expect(output).toEqual(files.get("out.pdf"));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["api", "command"])("sorts embedded file keys by PDF string bytes through the %s", async mode => {
  const doc = PdfDocument.create(); doc.addPage();
  const paths = ["note.txt", "img.png", "a/z.txt", "z/a.txt", "é.txt", "€.txt", "中.txt"];
  const files = new Map([["in.pdf", doc.save()], ...paths.map(path => [path, new TextEncoder().encode(path)] as const)]);
  const args = ["in.pdf", "attach_files", ...paths, "output", "out.pdf"];
  let output: Uint8Array;
  if (mode === "api") {
    expect((await runPdftkCli(args, files)).exitCode).toBe(0);
    output = files.get("out.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await mkdirFusePath(fs, "/a"); await mkdirFusePath(fs, "/z");
    for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
    const carrier = createCommandArguments(args);
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0);
    output = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
  const result = PdfDocument.load(output);
  const names = result.cos.resolveDict(dictGet(result.cos.resolveDict(result.cos.rootRef)!, "Names"))!;
  const tree = result.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
  const pairs = result.cos.resolveArray(dictGet(tree, "Names"))!;
  expect(pairs.items.filter((_, index) => index % 2 === 0).map(node => node.kind === "string" ? node.bytes : undefined)).toEqual(["a.txt", "img.png", "note.txt", "z.txt", "€.txt", "é.txt", "中.txt"].map(name => cosString(name).bytes));
  const unpacked = new Map([["out.pdf", output]]);
  expect((await runPdftkCli(["out.pdf", "unpack_files"], unpacked)).exitCode).toBe(0);
  for (const path of paths) expect(unpacked.get(path.slice(path.lastIndexOf("/") + 1))).toEqual(files.get(path));
});

it.each([undefined, "2", "end"])("keeps attachment scope exclusive for to_page %s", async page => {
  const doc = PdfDocument.create(); doc.addPage(); doc.addPage();
  const files = new Map([["in.pdf", doc.save()], ["note.txt", new TextEncoder().encode("a note\n")]]);
  const result = await runPdftkCli(["in.pdf", "attach_files", "note.txt", ...(page ? ["to_page", page] : []), "output", "out.pdf"], files);
  expect(result.exitCode).toBe(0);
  const output = PdfDocument.load(files.get("out.pdf")!);
  const root = output.cos.resolveDict(output.cos.rootRef)!;
  const names = output.cos.resolveDict(dictGet(root, "Names"));
  const tree = names && output.cos.resolveDict(dictGet(names, "EmbeddedFiles"));
  if (page) {
    expect(tree).toBeUndefined();
    expect(dictGet(output.getPage(0).pageDict, "Annots")).toBeUndefined();
    const annots = output.cos.resolveArray(dictGet(output.getPage(1).pageDict, "Annots"))!;
    expect(annots.items).toHaveLength(1);
    const annot = output.cos.resolveDict(annots.items[0])!;
    expect(dictGet(annot, "Subtype")).toMatchObject({ kind: "name", decoded: "FileAttachment" });
  } else {
    expect(output.cos.resolveArray(dictGet(tree!, "Names"))!.items).toHaveLength(2);
    for (const index of [0, 1]) expect(dictGet(output.getPage(index).pageDict, "Annots")).toBeUndefined();
  }
  expect((await runPdftkCli(["out.pdf", "unpack_files", "output", "unpacked"], files)).exitCode).toBe(0);
  expect(files.get("unpacked/note.txt")).toEqual(files.get("note.txt"));
});


it.each(["api", "command"])("allocates unique attachment keys through the %s", async mode => {
  for (const existing of [[], ["shared.bin"], ["shared.bin", "shared.bin-1"]]) for (const nested of [false, true]) {
    const doc = PdfDocument.create(); doc.addPage();
    const pairs = existing.flatMap((key, index) => {
      const stream = doc.cos.allocateObject(cosStream(Uint8Array.of(index, 0, 255), { dict: cosDict({ Type: cosName("EmbeddedFile") }) }));
      const spec = doc.cos.allocateObject(cosDict({ F: cosString("shared.bin"), UF: cosString("shared.bin"), EF: cosDict({ F: stream }) }));
      return [cosString(key), spec];
    });
    const leaf = cosDict({ Names: cosArray(pairs) });
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: nested ? cosDict({ Kids: cosArray([doc.cos.allocateObject(leaf)]) }) : leaf }));
    const payload = Uint8Array.of(42, 0, 128);
    const files = new Map([["in.pdf", doc.save()], ["shared.bin", payload]]);
    const args = ["in.pdf", "attach_files", "shared.bin", "shared.bin", "output", "out.pdf"];
    let output: Uint8Array;
    if (mode === "api") {
      expect((await runPdftkCli(args, files)).exitCode).toBe(0);
      output = files.get("out.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
      const carrier = createCommandArguments(args);
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
      expect(result.exitCode).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    const loaded = PdfDocument.load(output);
    const names = loaded.cos.resolveDict(dictGet(loaded.cos.resolveDict(loaded.cos.rootRef)!, "Names"))!;
    const tree = loaded.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    expect(dictGet(tree, "Kids")).toBeUndefined();
    const items = loaded.cos.resolveArray(dictGet(tree, "Names"))!.items;
    const actual = [];
    for (let i = 0; i < items.length; i += 2) {
      const key = loaded.cos.resolve(items[i])!;
      const spec = loaded.cos.resolveDict(items[i + 1])!;
      const f = loaded.cos.resolve(dictGet(spec, "F"))!, uf = loaded.cos.resolve(dictGet(spec, "UF"))!;
      const stream = loaded.cos.resolve(dictGet(loaded.cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
      if (key.kind !== "string" || f.kind !== "string" || uf.kind !== "string" || stream.kind !== "stream") throw new Error("Invalid attachment");
      actual.push([decodePdfString(key), decodePdfString(f), decodePdfString(uf), [...loaded.cos.decodeStream(stream)]]);
    }
    expect(actual).toEqual(Array.from({ length: existing.length + 2 }, (_, i) => [i ? `shared.bin-${i}` : "shared.bin", "shared.bin", "shared.bin", i < existing.length ? [i, 0, 255] : [...payload]]));
  }
});
