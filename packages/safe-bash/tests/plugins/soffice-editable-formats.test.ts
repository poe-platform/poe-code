import assert from "node:assert/strict";
import { test } from "node:test";
import { runSofficeCli } from "../../src/commands/soffice/index.js";

test("bundled soffice exports an editable spreadsheet and encoded text", async () => {
  const csv = new TextEncoder().encode("item,qty\nwidget,3\n"), files = new Map([["/book.csv", csv]]);
  const converted = await runSofficeCli(["--convert-to", "fods:OpenDocument Spreadsheet Flat XML", "/book.csv"], files);
  assert.equal(converted.exitCode, 0, converted.stderr);
  const flat = new TextDecoder().decode(files.get("/book.fods")!);
  assert.ok(flat.includes("office:document"));
  assert.ok(flat.includes('office:value="3"'));
  const text = await runSofficeCli(["--convert-to", "txt:Text (encoded):UNICODE,CRLF", "--outdir", "/export", "/book.csv"], files);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.deepEqual(files.get("/export/book.txt"), new Uint8Array(Buffer.from("\uFEFFitem\tqty\r\nwidget\t3\r\n", "utf16le")));
  assert.deepEqual(files.get("/book.csv"), csv);
});
