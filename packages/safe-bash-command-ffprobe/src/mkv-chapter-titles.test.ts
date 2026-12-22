import { expect, it } from "vitest";
import { evalSyncFfprobe } from "./media.js";
import fixture from "../../mp4-ast/src/fixtures/chapter-title-presence.json" with { type: "json" };

it.each([false, true])("preserves native Matroska chapter title presence (untitled=%s)", untitled => {
  const bytes = Buffer.from(untitled ? fixture.untitledHex : fixture.titledHex, "hex");
  const stdout = evalSyncFfprobe(bytes, ["-v", "error", "-show_chapters", "-of", "json", "-"]);
  const expected = fixture.cases.find(row => row.name === (untitled ? "copy-untitled-native" : "copy"))!.chapters;
  expect(JSON.parse(stdout!).chapters).toEqual(expected);
});
