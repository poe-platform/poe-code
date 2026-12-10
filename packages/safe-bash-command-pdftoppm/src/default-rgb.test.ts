import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const fixture = PdfDocument.load(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-transparency_group.pdf", import.meta.url)));
const profile = [...fixture.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
if (profile?.kind !== "stream") throw new Error("Missing ICC fixture");
const profileBytes = fixture.cos.decodeStream(profile);

async function retained(argv: string[], files: Map<string, Uint8Array>) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", files.get("input.pdf")!);
  const argumentValues = createCommandArguments(argv);
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  files.set("page.png", await readFuseFile(fs, "/page.png"));
  return result;
}

for (const run of [runPdftoppmCli, runPdftoppmCliSync, retained]) {
  it.each(["fill", "stroke", "selected", "form"])(`${run.name} applies DefaultRGB to %s within resource scope`, async kind => {
    const outputs: Uint8Array[] = [];
    for (const mode of ["default", "explicit", "none"]) {
      const doc = PdfDocument.create(), page = doc.addPage([12, 12]);
      const icc = doc.cos.allocateObject(cosStream(cosDict({ N: cosNumber(3), Alternate: cosName("DeviceRGB") }), profileBytes));
      const resources = cosDict({ ColorSpace: doc.cos.allocateObject(cosDict({ [mode === "default" ? "DefaultRGB" : "Profile"]: cosArray([cosName("ICCBased"), icc]) })) });
      const stroke = kind === "stroke";
      const color = mode === "explicit" ? `/Profile ${stroke ? "CS" : "cs"} .8 .6 .2 ${stroke ? "SCN" : "scn"}`
        : kind === "selected" ? "/DeviceRGB cs .8 .6 .2 sc" : `.8 .6 .2 ${stroke ? "RG" : "rg"}`;
      const content = `${color} ${stroke ? "4 w 2 6 m 10 6 l S" : "0 0 12 12 re f"}`;
      if (kind === "form") {
        const form = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 12, 12].map(value => cosNumber(value))), Resources: resources }), new TextEncoder().encode(content)));
        // The form overrides the page's unprofiled resources; restoring the page
        // scope must also restore device RGB for the right-hand half.
        dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ F: form }) }));
        page.setRawContentStream(new TextEncoder().encode("/F Do .8 .6 .2 rg 6 0 6 12 re f"));
      } else {
        dictSet(page.pageDict, "Resources", resources);
        page.setRawContentStream(new TextEncoder().encode(content));
      }
      const files = new Map([["input.pdf", doc.save()]]);
      expect((await run(["-png", "-r", "72", "-singlefile", "input.pdf", "page"], files)).exitCode).toBe(0);
      const bitmap = decodePng(files.get("page.png")!);
      const pixel = (6 * bitmap.width + 3) * 4;
      expect([...bitmap.data.slice(pixel, pixel + 3)]).toEqual(mode === "none" ? [204, 153, 51] : [221, 154, 34]);
      if (kind === "form") expect([...bitmap.data.slice(pixel + 24, pixel + 27)]).toEqual([204, 153, 51]);
      outputs.push(bitmap.data);
    }
    expect(outputs[0]).toEqual(outputs[1]);
    expect(outputs[0]).not.toEqual(outputs[2]);
  });
}
