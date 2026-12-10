import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand } from "./index.js";

const image = "BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000 0000ff> EI";

test.each([
  ["crossed tags", `/P <</MCID 0>> BDC q 50 0 0 50 10 10 cm EMC /Figure <</MCID 1>> BDC ${image} Q EMC`],
  ["XObject image", "/P <</MCID 0>> BDC q 50 0 0 -50 10 60 cm EMC /Figure <</MCID 1>> BDC /X9 Do Q EMC"],
  ["nested tags", `q 50 0 0 50 10 10 cm /Figure <</MCID 1>> BDC ${image} EMC Q`],
  ["plain tags", `/P BMC q 50 0 0 50 10 10 cm EMC /Figure BMC ${image} Q EMC`],
  ["filled path", "/P BMC q 50 0 0 50 10 10 cm EMC /Figure BMC 1 0 0 rg 0 0 1 1 re f Q EMC"],
])("preserves graphics state across %s", async (_name, content) => {
  const doc = PdfDocument.create();
  const page = doc.addPage([200, 100]);
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ X9: doc.cos.allocateObject(cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(1),
    ColorSpace: cosName("DeviceRGB"), BitsPerComponent: cosNumber(8),
  }), new Uint8Array([255, 0, 0, 0, 0, 255]))) }) }));
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(content))));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const argumentValues = createCommandArguments(["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"]);
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  expect(result.exitCode).toBe(0);
  const bitmap = decodePng(await readFuseFile(fs, "/out.png"));
  const pixel = (x: number, y: number) => Array.from(bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4));
  expect(pixel(20, 60)).toEqual([255, 0, 0, 255]);
  expect(pixel(0, 99)).toEqual([255, 255, 255, 255]);
});
