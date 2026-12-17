import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { svgStyles } from "./style.js";

test("parses CSS, generates declaration values and decodes escaped selectors", () => {
  const root = parseXml('<svg><rect id="shape:1" class="paint:red" style="stroke-width: 2px"/></svg>');
  const rect = root.children[0]!;
  const styles = svgStyles(root, String.raw`#shape\:1.paint\:red { fill: rgb(255, 0, 0); stroke: blue }`);
  expect(styles(rect, {})).toMatchObject({
    fill: "rgb(255,0,0)",
    stroke: "blue",
    "stroke-width": "2px",
  });
});
