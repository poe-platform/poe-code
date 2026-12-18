import { expect, it } from "vitest";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";
import { createDocxInspectionCommandEngine, inspectDocumentTable } from "../../src/sdk.js";
import { textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

it("publishes structural edits to admitted omitted and controlled cells through the command", async () => {
  const bytes = await textFixture('<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:sdt><w:sdtPr/><w:sdtContent><w:tc><w:p><w:r><w:t>Kept</w:t></w:r></w:p></w:tc></w:sdtContent></w:sdt></w:tr></w:tbl>');
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["tables", "rows", "add", "-", "--table", "1", "--output", "-"].map(s => new TextEncoder().encode(s)),
    cwd: "/", signal: textContext.signal, filesystem: streamingFixture(function () { throw new Error("Unexpected file read"); }),
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { output.push(chunk); } }, stderr: { async write(chunk) { errors.push(chunk); } }
  });
  expect(result.exitCode, new TextDecoder().decode(Buffer.concat(errors))).toBe(0);
  const table = (await inspectDocumentTable(Buffer.concat(output), { table: 1 }, textContext)).item.details;
  expect(table).toMatchObject({ rows: 2, columns: 2 });
  expect(table.cells.map(cell => cell.text)).toEqual(["Kept", "", ""]);
});
