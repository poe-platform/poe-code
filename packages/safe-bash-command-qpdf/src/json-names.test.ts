import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Native qpdf uses canonical lowercase escapes in v1, decoded names in v2.
const names = ["plain", "text/plain", "image/x-png", "has space", "has#hash", "bracket[", "brace{", "percent%", "paren(", "literal#2f", "close]})", "angle<>"];
const escaped = ["plain", "text#2fplain", "image#2fx-png", "has#20space", "has#23hash", "bracket#5b", "brace#7b", "percent#25", "paren#28", "literal#232f", "close#5d#7d#29", "angle#3c#3e"];

for (const version of [1, 2]) for (const wide of [false, true]) it(`preserves JSON ${version} names across all routes (wide=${wide})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage(), root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const values = cosArray(names.map(name => cosName(name)));
  const dictionary = cosDict({ "QA names": values, "literal#2f": cosName("literal#2f") });
  if (wide) for (let i = 0; i < 65; i++) dictSet(dictionary, `padding${i}`, cosNumber(i));
  const object = doc.cos.allocateObject(dictionary);
  dictSet(root, "Control", object);
  const stream = doc.cos.allocateObject(cosStream(new Uint8Array(), { dict: cosDict({ Subtype: cosName("text/plain") }) }));
  dictSet(root, "Stream", stream);
  dictSet(root, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("has space") })]) }));
  const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString("test"), V: dictionary }));
  dictSet(root, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
  dictSet(page.dict, "Annots", cosArray([widget]));
  const outline = doc.cos.allocateObject(cosDict({ Title: cosString("test"), Dest: cosArray([page.ref, dictionary]) }));
  dictSet(root, "Outlines", cosDict({ First: outline, Last: outline }));
  const expected: Record<string, unknown> = { [version === 1 ? "/QA#20names" : "/QA names"]: (version === 1 ? escaped : names).map(name => `/${name}`) };
  expected[version === 1 ? "/literal#232f" : "/literal#2f"] = version === 1 ? "/literal#232f" : "/literal#2f";
  if (wide) for (let i = 0; i < 65; i++) expected[`/padding${i}`] = i;
  const input = doc.save(), args = [`--json=${version}`, "in.pdf"];
  const sync = runQpdfCliSync(args, new Map([["in.pdf", input]]));
  const buffered = await runQpdfCli(args, new Map([["in.pdf", input]]));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const chunks: Uint8Array[] = [];
  const retained = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write() {} } });
  for (const result of [sync, buffered, retained]) assert.equal(result.exitCode, 0);
  for (const output of [sync.stdout, buffered.stdout, Buffer.concat(chunks).toString()]) {
    const json = JSON.parse(output);
    assert.deepEqual(version === 1 ? json.objects[`${object.objectNumber} 0 R`] : json.qpdf[1][`obj:${object.objectNumber} 0 R`].value, expected);
    const streamDict = version === 1 ? json.objects[`${stream.objectNumber} 0 R`] : json.qpdf[1][`obj:${stream.objectNumber} 0 R`].stream.dict;
    assert.equal(streamDict["/Subtype"], version === 1 ? "/text#2fplain" : "/text/plain");
    assert.deepEqual(json.pages[0].label, { "/S": version === 1 ? "/has#20space" : "/has space", "/St": 1 });
    assert.deepEqual(json.acroform.fields[0].value, expected);
    assert.deepEqual(json.outlines[0].dest[1], expected);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
