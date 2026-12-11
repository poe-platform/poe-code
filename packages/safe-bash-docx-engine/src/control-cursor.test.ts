import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { editDocumentControls, inspectDocumentControls } from "./controls.js";
import { textContext, textFixture, run } from "../tests/fixtures/text.js";

const context = { signal: textContext.signal, encoding: { order: "input", compression: "store" } } as const;
const cursor = '<w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/>';

it("fills the original Apache POI table-cell cursor control", async () => {
  const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/apache-poi-cursor-control/Bug55142.docx", import.meta.url)));
  const original = input.slice(), chunks: Uint8Array[] = [];
  await editDocumentControls(input, { control: 8, text: "Ready", output: "-" }, { ...context, stdout: { async write(bytes) { chunks.push(bytes); } } });
  expect(chunks).toHaveLength(1);
  expect((await inspectDocumentControls(chunks[0]!, { control: 8 }, context)).items[0]).toMatchObject({ id: "-1111809939", value: "Ready" });
  expect(input).toEqual(original);
});

it.each([false, true])("fills an empty cursor in block content (strict=%s)", async strict => {
  const input = await textFixture(`<w:sdt><w:sdtPr/><w:sdtContent><w:p>${run("Old")}${cursor}</w:p></w:sdtContent></w:sdt>`, {}, strict);
  const chunks: Uint8Array[] = [];
  await editDocumentControls(input, { control: 1, text: "Ready", output: "-" }, { ...context, stdout: { async write(bytes) { chunks.push(bytes); } } });
  expect((await inspectDocumentControls(chunks[0]!, {}, textContext)).items[0]!.value).toBe("Ready");
});

it("refuses named control bookmarks without publishing", async () => {
  const input = await textFixture(`<w:p><w:sdt><w:sdtPr/><w:sdtContent>${run("Old")}${cursor.replace("_GoBack", "Keep")}</w:sdtContent></w:sdt></w:p>`);
  const write = vi.fn();
  await expect(editDocumentControls(input, { control: 1, text: "Ready", output: "-" }, { ...context, stdout: { write } })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(write).not.toHaveBeenCalled();
});
