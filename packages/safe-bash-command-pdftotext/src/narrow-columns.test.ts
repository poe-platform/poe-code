import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

const cases: { name: string; bytes: Uint8Array; flags: string[]; expected: string }[] = [];
const table = PdfDocument.create(), page = table.addPage();
const rows = [["Name", "Qty", "Price"], ["Apple", "3", "1.50"], ["Banana", "12", "0.25"], ["Cherry tomato", "100", "12.00"]];
for (const [row, cells] of rows.entries()) for (const [column, text] of cells.entries()) {
  page.drawText(text, { x: [72, 170, 200][column]!, y: 700 - row * 18, size: 10 });
}
cases.push({ name: "narrow table layout", bytes: table.save(), flags: ["-layout"], expected: "Name            Qty   Price\nApple           3     1.50\nBanana          12    0.25\nCherry tomato   100   12.00\n\f" });
cases.push({ name: "narrow table logical blocks", bytes: table.save(), flags: [], expected: rows.flat().join("\n\n") + "\n\n\f" });
const spaces = PdfDocument.create(), spacedPage = spaces.addPage();
spacedPage.drawText("code:  x = 1;   y = 2", { x: 72, y: 700, size: 10, font: "Courier" });
spacedPage.drawText("Total:     42", { x: 72, y: 680, size: 10 });
cases.push({ name: "literal space columns", bytes: spaces.save(), flags: ["-layout"], expected: "code:    x = 1;   y = 2\n\nTotal:   42\n\f" });
const kerned = PdfDocument.create(), kernedPage = kerned.addPage();
kernedPage.drawText("A", { x: 72, y: 700, size: 10 });
kernedPage.setRawContentStream(new TextEncoder().encode("BT /F1 10 Tf 72 700 Td [(Qty) -1330 (Price)] TJ ET"));
cases.push({ name: "TJ column gap", bytes: kerned.save(), flags: ["-layout"], expected: "Qty   Price\n\f" });
for (const { name, bytes, flags, expected } of cases) it(name, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const args = createCommandArguments([...flags, "/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), expected);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  const direct = extractPdfToTextBytes(bytes, flags);
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.output, expected);
});
