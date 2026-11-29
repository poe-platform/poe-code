import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { runPdftoppmCli } from "./index.js";

it.each(["memory", "stored"])("renders LibreOffice subset TrueType text through %s", async mode => {
  const bytes = readFileSync(new URL("../../pdf-ast/src/fixtures/libreoffice-text.pdf", import.meta.url));
  let png: Uint8Array;
  if (mode === "memory") png = PdfDocument.load(bytes).renderPageToPng(0, { scale: 1 });
  else {
    const files = new Map<string, Uint8Array>([["hello.pdf", bytes]]);
    const result = await runPdftoppmCli(["-png", "-r", "72", "-f", "1", "-l", "1", "hello.pdf", "out"], files);
    expect(result.exitCode).toBe(0);
    png = files.get("out-1.png")!;
  }
  const bitmap = decodePng(png);
  expect([bitmap.width, bitmap.height]).toEqual([612, 792]);
  let dark = 0;
  for (let i = 0; i < bitmap.data.length; i += 4) if (bitmap.data[i]! < 255) dark++;
  expect(dark).toBeGreaterThan(500);
});
