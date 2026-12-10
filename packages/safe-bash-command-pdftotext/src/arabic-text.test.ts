import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const fixture = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-ArabicCIDTrueType.pdf", import.meta.url));
const arabic = "اﻧﻮاع اﳋﻄﻮط اﻟﻌﺮﺑﻴﺔ";
const rle = "\u202b", lre = "\u202a", pop = "\u202c";
const control = PdfDocument.load(fixture);
control.getPage(0).drawText("Latin QA 226", { x: 70, y: 300, size: 12 });
const rawArabic = arabic.split(" ").reverse().map(word => rle + word + pop).join("");
const cases = [
  { name: "four embedded fonts", input: fixture, logical: Array(4).fill(rle + arabic + pop) as string[], raw: Array(4).fill(rawArabic) as string[] },
  { name: "Latin control", input: control.save(), logical: [...Array(4).fill(rle + arabic + pop), rle + lre + "Latin QA 226" + pop + pop] as string[], raw: [...Array(4).fill(rawArabic), "Latin QA 226"] as string[] },
];
// Native Poppler 24.02.0 oracles, using a ToUnicode map for positioned glyphs.
for (const [visual, logical, raw] of [
  ["ﺔﻴﺑﺮﻌﻟا (12.34) ﺔﻴﺑﺮﻌﻟا", "\u202bاﻟﻌﺮﺑﻴﺔ )\u202a (12.34\u202cاﻟﻌﺮﺑﻴﺔ\u202c", "\u202bاﻟﻌﺮﺑﻴﺔ\u202c (12.34) \u202bاﻟﻌﺮﺑﻴﺔ\u202c"],
  ["Latin characters 123 ﺔﻴﺑﺮﻌﻟا", "Latin characters 123 \u202bاﻟﻌﺮﺑﻴﺔ\u202c", "Latin characters 123 \u202bاﻟﻌﺮﺑﻴﺔ\u202c"],
  ["ﺔﻴﺑﺮﻌﻟا ١٢٣ ﺔﻴﺑﺮﻌﻟا", "\u202bاﻟﻌﺮﺑﻴﺔ \u202a ١٢٣\u202cاﻟﻌﺮﺑﻴﺔ\u202c", "\u202bاﻟﻌﺮﺑﻴﺔ\u202c ١٢٣ \u202bاﻟﻌﺮﺑﻴﺔ\u202c"],
]) {
  const doc = PdfDocument.create(), page = doc.addPage(), chars = Array.from(visual!);
  const hex = (value: number) => value.toString(16).padStart(2, "0");
  const cmap = doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "1 begincodespacerange <00> <ff> endcodespacerange\n" + chars.length + " beginbfchar\n" +
    chars.map((ch, i) => `<${hex(i + 33)}> <${ch.charCodeAt(0).toString(16).padStart(4, "0")}>`).join("\n") + "\nendbfchar"
  )));
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier"), ToUnicode: cmap }));
  dictSet(page.getResourcesDict(), "Font", cosDict({ F: font }));
  page.setRawContentStream("BT /F 12 Tf 30 700 Td <" + chars.map((_, i) => hex(i + 33)).join("") + "> Tj ET");
  cases.push({ name: visual!, input: doc.save(), logical: [logical!], raw: [raw!] });
}
for (const flags of [[], ["-layout"], ["-raw"]]) for (const { name, input, logical, raw } of cases) {
  test(`Arabic logical characters and controls in both command paths: ${flags} ${name}`, async () => {
    const args = [...flags, "/arabic.pdf", "-"];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/arabic.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const buffered = await runPdftotextCli(args, new Map([["/arabic.pdf", input]]));
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    for (const output of [Buffer.concat(stdout).toString(), buffered.output]) {
      const lines = output.split("\n").map(line => line.replaceAll("\f", "").trim()).filter(Boolean);
      // Font-dependent raw gaps and layout padding are independent of bidi.
      const normalize = (line: string) => flags.includes("-raw") ? line.replaceAll(" ", "") : line;
      if (flags.includes("-raw")) assert.deepEqual(lines.map(normalize), raw.map(normalize));
      else assert.deepEqual(lines.sort(), [...logical].sort());
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

for (const replacement of ["السلام عليكم", "السلام_عليكم", "السلام", "FIRST SECOND THIRD", "نحن الآن في شهر رمضان 1447 هجري"]) {
  const doc = PdfDocument.create(), page = doc.addPage();
  page.drawText("", { x: 30, y: 700, font: "Courier" });
  const hex = "feff" + Array.from(replacement).map(ch => ch.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  page.setRawContentStream(`BT /F1 12 Tf 30 700 Td (Guten Tag ) Tj /Span << /ActualText <${hex}> >> BDC (replacement) Tj EMC ( Good afternoon) Tj ET`);
  const input = doc.save();
  for (const flags of [[], ["-layout"], ["-raw"]]) test(`preserves ActualText word boundaries and adjacent Latin spaces: ${flags} ${replacement}`, async () => {
    const args = [...flags, "/arabic.pdf", "-"];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/arabic.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const buffered = await runPdftotextCli(args, new Map([["/arabic.pdf", input]]));
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    assert.equal(Buffer.concat(stdout).toString(), buffered.output);
    assert.ok(buffered.output.includes("Good afternoon"));
    if (flags.includes("-raw") && replacement === "السلام عليكم") {
      assert.equal(buffered.output, "Guten Tag \u202bمكيلع مالسلا\u202c Good afternoon\f");
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
