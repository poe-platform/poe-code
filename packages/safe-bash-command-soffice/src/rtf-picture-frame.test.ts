import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-picture-frame/reference.json" with {type: "json"};

const png = readFileSync(new URL("./fixtures/rtf-picture-frame/source.png", import.meta.url)).toString("hex");
const font = String.raw`\pard\plain\f0\fs24\kerning0`;
const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "/input.rtf"];
function inputFor(location: string, size: number[]) {
  const picture = String.raw`{\pict\pngblip\picw64\pich40\picwgoal${size[0]! * 20}\pichgoal${size[1]! * 20} ${png}}`;
  const body = location === "alone" ? `${font} ${picture}\\par` : location === "inline" ? `${font} H ${picture} H\\par`
    : String.raw`\trowd\trgaph0\trleft0\cellx4320\cellx8640${font}\intbl H ${picture} H\cell${font}\intbl RIGHT.\cell\row`;
  return new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Courier New;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440${body}${font} RESET.\par}`);
}

async function convert(input: Uint8Array, route: "command" | "file" | "bytes" | "sync") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "bytes" ? await runSofficeCli(args, files) : route === "sync" ? runSofficeCliSync(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const output = route === "bytes" || route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.notDeepEqual(output, previous);
    return PdfDocument.load(output);
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const) for (const expected of reference.cases)
it(`retains the recorded uncropped RTF picture frame (${expected.location}, ${expected.size.join("x")}, ${route})`, async () => {
  const input = inputFor(expected.location, expected.size);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
  const pdf = await convert(input, route), page = pdf.getPage(0), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1); assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(images.length, 1);
  const image = images[0]!;
  assert.deepEqual([image.width, image.height], [64, 40]);
  assert.deepEqual([image.matrix[0], image.matrix[3]], expected.size);
  assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"), reference.rgbSha256);
  assert.ok(image.clipRect, "uncropped pictures retain the Writer frame clip");
  const [x, recordedY, width, height] = expected.clip as [number, number, number, number];
  // The buffered renderer's existing cell layout is 6pt lower. Clipping must
  // follow that frame without changing layout to repair a separate discrepancy.
  const y = recordedY - (route === "sync" && expected.location === "cell" ? 6 : 0);
  for (const [i, value] of [x, y, x + width, y + height].entries()) assert.ok(Math.abs(image.clipRect[i]! - value) < 0.00001, `clip edge ${i}: ${image.clipRect[i]} vs ${value}`);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.location === "alone" ? "RESET." : expected.location === "inline" ? "H  HRESET." : "H  HRIGHT.RESET.");
  assert.ok(glyphs.every(g => !g.clipRect && !g.clipPaths?.length), "picture clipping must end before surrounding text");
});

for (const route of ["file", "bytes"] as const) it(`retains frame clipping through the ${route} API`, async () => {
  const pdf = await convert(inputFor("cell", [47.5, 29.75]), route);
  const clip = pdf.getPage(0).evaluateDisplayList().images[0]!.clipRect;
  assert.ok(clip);
  assert.ok(Math.abs(clip[1] - (route === "bytes" ? 684.299 : 690.299)) < 0.00001);
});
