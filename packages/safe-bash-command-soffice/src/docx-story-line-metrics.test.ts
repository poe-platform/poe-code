import assert from "node:assert/strict";
import { it } from "node:test";
import { DocxStoryLines } from "./docx-stories.js";

it("keeps unsized, empty and image story line safeguards", () => {
  const lines = new DocxStoryLines<string>(100, 60);
  lines.add("Text\n");
  lines.endLine();
  lines.addImage("image", 4, 4);
  lines.endLine();
  lines.add("Small", {size: 6});
  lines.addImage("image", 4, 4);
  lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.height), [15, 15, 15, 15]);
  assert.throws(() => lines.endLine(), /does not fit/);
});

it("bounds explicitly sized text and resets its height after wrapping", () => {
  const lines = new DocxStoryLines(27, 18.4);
  lines.add("MMMMMMMM\n", {size: 8});
  assert.deepEqual(lines.lines.map(line => line.height), [9.2, 9.2]);
  assert.equal(lines.lines.flatMap(line => line.runs).map(run => "text" in run ? run.text : "").join(""), "MMMMMMMM");
  assert.throws(() => lines.add("M", {size: 8}), /does not fit/);
});
