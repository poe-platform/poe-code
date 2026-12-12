import assert from "node:assert/strict";
import { it } from "node:test";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";

it("retains Unicode stories without requiring a PDF font", () => {
  const story = new DocxStoryContent(100, 60);
  const text = "A🙂e\u0301\n";
  story.add(text, {size: 12});
  story.finish();
  assert.deepEqual(story.parts, [{text, size: 12}]);
  assert.throws(() => renderDocxStory(story.parts, 100, 60, 1, 1), /E_CAPABILITY/);
  assert.throws(() => story.add("🙂".repeat(100), {size: 12}), /does not fit/);
});

it("bounds Unicode table stories while retaining their original text", () => {
  const cell = new DocxStoryContent(100, 60);
  cell.add("🙂\n");
  const story = new DocxStoryContent(100, 60);
  story.addRow([{width: 100, parts: cell.parts}]);
  story.finish();
  assert.deepEqual(story.parts, [{row: [{width: 100, parts: [{text: "🙂\n"}]}]}]);
  assert.throws(() => renderDocxStory(story.parts, 100, 60, 1, 1), /E_CAPABILITY/);
  assert.throws(() => {
    for (let row = 0; row < 10; row++) story.addRow([{width: 100, parts: cell.parts}]);
  }, /does not fit/);
});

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
