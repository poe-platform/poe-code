import { expect, it, vi } from "vitest";
import * as paths from "./location-index.js";
import { replaceDocumentText } from "./text-replace.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

it("does not compare unrelated paragraph selections", async () => {
  const input = await textFixture(paragraph("coast") + paragraph("unchanged").repeat(127));
  const contains = vi.spyOn(paths, "pathContains");
  try {
    await replaceDocumentText(input, { find: "coast", with: "shore", all: true, output: "-" }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write() {} }
    });
    expect(contains.mock.calls.length).toBeLessThan(128 * 8);
  } finally {
    contains.mockRestore();
  }
});
