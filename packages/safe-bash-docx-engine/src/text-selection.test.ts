import { expect, it } from "vitest";
import { DocumentBudget } from "./budget.js";
import { pathContains } from "./location-index.js";
import type { Location } from "./location-token.js";
import { TextSelectionIndex } from "./text-selection.js";

function location(path: number[], story = "body", kind: Location["kind"] = "paragraph", range: Location["value"]["range"] = null): Location {
  return { kind, token: JSON.stringify([story, path, range]), positions: {}, value: {
    version: 1, sourceSha256: "0".repeat(64), generation: 0, part: "/word/document.xml", story, path, range
  } };
}

it("preserves ordered ancestor, descendant, exact and range overlaps within each story", () => {
  const selected = [
    location([0, 1, 2], "body", "run", { start: 1, end: 3 }),
    location([0], "body", "story"), location([0, 1]),
    location([0, 1], "body", "paragraph", { start: 2, end: 4 }),
    location([0, 10]), location([0, 1], "header"),
    location([0, 3], "body", "cell"), location([0, 3, 0], "body", "control"),
    location([0, 3, 0, 1]), location([0, 3, 0, 1, 0]),
    location([0, 1, 2, 0], "text-box"), location([], "footer", "story")
  ];
  const index = new TextSelectionIndex(selected, new DocumentBudget());
  for (const story of ["body", "header", "footer", "text-box", "absent"]) {
    for (const path of [[], [0], [0, 1], [0, 1, 2], [0, 2], [0, 10], [0, 3, 0], [0, 3, 0, 1]]) {
      const paragraph = location(path, story);
      expect(index.overlapping(paragraph)).toEqual(selected.filter(target => target.value.story === story &&
        (pathContains(target.value.path, path) || pathContains(path, target.value.path))));
    }
  }
});

it.each([32, 128, 512, 1024, 4096])("bounds selection join work linearly for %i paragraphs", count => {
  const selected = Array.from({ length: count + 2 }, (_, i) => location([0, i]));
  const budget = new DocumentBudget();
  const index = new TextSelectionIndex(selected, budget);
  for (const paragraph of [...selected, location([0, 0], "header"), location([0, 0], "footer")]) {
    expect(index.overlapping(paragraph)).toEqual(paragraph.value.story === "body" ? [paragraph] : []);
  }
  expect(budget.usage.work).toBeLessThan((count + 4) * 10);
});

it("charges index memory and work and respects cancellation", () => {
  const selected = [location([0, 1])];
  expect(() => new TextSelectionIndex(selected, new DocumentBudget({ retainedBytes: 1 }))).toThrow(/retainedBytes/);
  expect(() => new TextSelectionIndex(selected, new DocumentBudget({ work: 1 }))).toThrow(/work/);
  const abort = new AbortController();
  const index = new TextSelectionIndex(selected, new DocumentBudget({}, abort.signal));
  abort.abort("stop-selection");
  expect(() => index.overlapping(selected[0]!)).toThrow(/cancelled/);
});
