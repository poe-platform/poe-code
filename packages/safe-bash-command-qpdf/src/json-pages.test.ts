import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, dictSet, dictGet, dictDelete } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const version of [1, 2]) for (const mode of ["basic", "metadata", "compressed", "name", "name-tree", "action", "mask", "inherited"]) it(`matches native JSON ${version} pages (${mode})`, async () => {
  const rich = mode !== "basic";
  const doc = PdfDocument.create(), page = doc.addPage(); page.drawText("hello", { x: 10, y: 20 }); doc.addPage();
  if (rich) {
    const root = doc.cos.resolveDict(doc.cos.rootRef)!;
    dictSet(root, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("r"), P: cosString("π"), St: cosNumber(4) })]) }));
    const dest = cosArray([page.ref, cosName("Fit")]);
    if (mode === "name") dictSet(root, "Dests", cosDict({ chapter: dest }));
    if (mode === "name-tree") dictSet(root, "Names", cosDict({ Dests: cosDict({ Names: cosArray([cosString("chapter"), dest]) }) }));
    const outline = doc.cos.allocateObject(cosDict({ Title: cosString("chapter"), ...(mode === "action" ? { A: cosDict({ S: cosName("GoTo"), D: dest }) } : { Dest: mode === "name" ? cosName("chapter") : mode === "name-tree" ? cosString("chapter") : dest }) }));
    dictSet(root, "Outlines", cosDict({ First: outline }));
    const image = cosStream(new Uint8Array([255, 0, 0]), { compress: mode === "compressed" });
    for (const [key, value] of Object.entries({ Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1), ColorSpace: cosName("DeviceRGB"), BitsPerComponent: cosNumber(8) })) dictSet(image.dict, key, value);
    if (mode === "mask") dictSet(image.dict, "ImageMask", cosBool(true));
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ Im: doc.cos.allocateObject(image) }) }));
  }
  if (mode === "inherited") {
    dictSet(doc.cos.resolveDict(dictGet(page.dict, "Parent"))!, "Resources", dictGet(page.dict, "Resources")!);
    dictDelete(page.dict, "Resources");
  }
  const input = doc.save(), args = [`--json=${version}`, "--json-key=pages", "in.pdf"];
  const ref = (node: { objectNumber: number; generationNumber: number }) => `${node.objectNumber} ${node.generationNumber} R`;
  const expected = { version, parameters: { decodelevel: "generalized" }, pages: doc.getPages().map((pg, index) => ({
    contents: [ref(dictGet(pg.dict, "Contents") as { objectNumber: number; generationNumber: number })],
    images: rich && mode !== "mask" && index === 0 ? [{ bitspercomponent: 8, colorspace: "/DeviceRGB", decodeparms: [null], filter: [mode === "compressed" ? "/FlateDecode" : null], filterable: true, height: 1, name: "/Im", object: `${doc.cos.maxObjectNumber} 0 R`, width: 1 }] : [],
    label: rich ? { "/P": version === 1 ? "π" : "u:π", "/S": "/r", "/St": 4 + index } : null,
    object: ref(pg.ref), outlines: rich && index === 0 ? [{ dest: [ref(page.ref), "/Fit"], object: `${doc.cos.maxObjectNumber - 1} 0 R`, title: "chapter" }] : [], pageposfrom1: index + 1
  })) };
  assert.deepEqual(JSON.parse(runQpdfCliSync(args, new Map([["in.pdf", input]])).stdout), expected);
  const buffered = await runQpdfCli(args, new Map([["in.pdf", input]]));
  assert.equal(buffered.exitCode, 0); assert.deepEqual(JSON.parse(buffered.stdout), expected);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const stdout: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0); assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), expected);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

// Native qpdf 12.4.2 expectations for pdf.js issue4246.pdf and an ASCII palette control.
// Source: mozilla/pdf.js at 9e2f31c8438ce32e38c4ef686c4698778315e708, test/pdfs/issue4246.pdf.
const palettes = JSON.parse(readFileSync(new URL("./fixtures/indexed-palettes.json", import.meta.url), "utf8"));
for (const palette of ["input", "ascii-palette"]) for (const flag of ["--json", "--json=2", "--json=1"]) for (const mode of ["full", "pages", "inline"]) for (const path of ["sync", "buffered", "command"]) {
  it(`preserves indexed palette and mask (${palette}, ${flag}, ${mode}, ${path})`, async () => {
    const input = readFileSync(new URL(`./fixtures/indexed-${palette}.pdf`, import.meta.url));
    const args = [flag, ...(mode === "pages" ? ["--json-key=pages"] : mode === "inline" ? ["--json-stream-data=inline"] : []), "in.pdf"];
    let stdout: string;
    if (path === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const chunks: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0); stdout = Buffer.concat(chunks).toString();
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = path === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr); stdout = result.stdout;
    }
    const value = JSON.parse(stdout), expected = palettes[palette];
    assert.deepEqual(value.pages, expected[flag === "--json=1" ? "v1" : "v2"]);
    if (flag !== "--json=1" && mode !== "pages") {
      assert.deepEqual(value.qpdf[1][`obj:${expected.v2[0].images[0].object}`].stream.dict["/ColorSpace"], expected.v2[0].images[0].colorspace);
      if (mode === "inline") for (const [key, hash] of Object.entries(expected.streams)) {
        assert.equal(createHash("sha256").update(Buffer.from(value.qpdf[1][key].stream.data, "base64")).digest("hex"), hash);
      }
    }
  });
}
