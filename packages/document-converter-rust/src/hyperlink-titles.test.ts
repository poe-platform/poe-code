import {expect, it} from "vitest";
import {convert} from "./index.js";

it("preserves hyperlink ScreenTips through the public Wasm converter", async () => {
  const output = await convert({
    mode: "pandoc", format: "docx",
    document: {
      metadata: {},
      blocks: [{t: "Para", c: [
        {t: "Link", c: [["", [], []], [{t: "Str", c: "label"}], ["#bookmark", 'café 東京 & "quoted"']]},
      ]}],
    },
  });
  expect(output.diagnostics).toEqual([]);
  expect(new TextDecoder().decode(output.bytes)).toContain(
    '<w:hyperlink w:anchor="bookmark" w:tooltip="café 東京 &amp; &quot;quoted&quot;">',
  );
});
