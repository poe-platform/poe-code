import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { JpxImage } from "../../pdf-ast/src/vendor/pdfjs-image-decoders.mjs";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

const encoded = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/rgb-lossless.jp2", import.meta.url)));
function pdf(bytes = encoded, inline = false) {
  const doc = PdfDocument.create(), page = doc.addPage([16, 16]);
  if (inline) {
    const prefix = new TextEncoder().encode("q 4 0 0 3 0 0 cm BI /W 8 /H 6 /F /JPXDecode ID ");
    const suffix = new TextEncoder().encode("\nEI Q");
    const contents = new Uint8Array(prefix.length + bytes.length + suffix.length);
    contents.set(prefix); contents.set(bytes, prefix.length); contents.set(suffix, prefix.length + bytes.length);
    dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(contents)));
    return doc.save();
  }
  const ref = doc.cos.allocateObject(cosStream(bytes, { compress: false, dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(4), Height: cosNumber(3), Filter: cosName("JPXDecode"),
  }) }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: ref }));
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("q 4 0 0 3 0 0 cm /Im Do Q"))));
  return doc.save();
}
afterEach(() => vi.restoreAllMocks());
it.each(["sync", "async", "command"].flatMap(route => ["rgb-lossless.jp2", "rgb-lossless.j2k", "gray-lossless.jp2", "inline"].map(name => ({route, name}))))("lists and copies JPX without decoding pixels through $route ($name)", async ({route, name}) => {
  const bytes = name === "inline" ? encoded : new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/${name}`, import.meta.url)));
  const input = pdf(bytes, name === "inline");
  const decode = vi.spyOn(JpxImage.prototype, "parseSteps").mockImplementation(function* () { yield 0; throw Error("pixel decoding forbidden"); });
  for (const flag of ["-list", "-jp2", "-all"]) {
    const argv = [flag, "in.pdf", ...(flag === "-list" ? [] : ["out"])];
    let stdout = "", stderr = "", exitCode: number;
    const files = new Map([["in.pdf", input]]);
    if (route === "command") {
      const fs = createMemoryFileSystem(); await fs.mkdir("/tmp"); await fs.writeFile("/in.pdf", input);
      const args = createCommandArguments(argv);
      ({ exitCode } = await createPdfimagesCommand().execute({command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: {write: async bytes => { stdout += new TextDecoder().decode(bytes); }}, stderr: {write: async bytes => { stderr += new TextDecoder().decode(bytes); }} }));
      if (exitCode === 0 && flag !== "-list") files.set("out-000.jp2", await fs.readFile("/out-000.jp2"));
      expect(await fs.readdir("/tmp")).toEqual([]);
    } else ({ exitCode, stdout, stderr } = await (route === "sync" ? runPdfimagesCliSync : runPdfimagesCli)(argv, files));
    expect({exitCode, stderr}).toEqual({exitCode: 0, stderr: ""});
    if (flag === "-list") expect(stdout).toContain(name.startsWith("gray") ? "8     6  gray    1   8  jpx" : "8     6  rgb     3   8  jpx");
    else expect(files.get("out-000.jp2")).toEqual(bytes);
  }
  expect(decode).not.toHaveBeenCalled();
});

it.each([runPdfimagesCliSync, runPdfimagesCli])("keeps PNG pixel decoding and rejects invalid native headers", async run => {
  const { decodePng, decodeJpxToRgba } = await import("@poe-code/pdf-ast");
  const files = new Map([["in.pdf", pdf()]]);
  expect((await run(["-png", "in.pdf", "out"], files)).exitCode).toBe(0);
  expect(decodePng(files.get("out-000.png")!).data).toEqual(decodeJpxToRgba(encoded));
  const invalid = new Map([["in.pdf", pdf(encoded.subarray(0, 20))]]);
  await expect(async () => run(["-jp2", "in.pdf", "out"], invalid)).rejects.toThrow("JPEG 2000");
  expect([...invalid.keys()]).toEqual(["in.pdf"]);
});

it("preserves deferred buffered bitmap access", async () => {
  const { extractDocumentImagesSteps, decodeJpxToRgba } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.load(pdf());
  const program = extractDocumentImagesSteps(doc.cos, { separateMasks: true, deferJpxPixels: true });
  let next = program.next(); while (!next.done) next = program.next();
  expect(next.value[0]!.bitmap.data).toEqual(decodeJpxToRgba(encoded));
});
