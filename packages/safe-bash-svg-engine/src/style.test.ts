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

test.each([
  ["inline overrides presentation", "", "FiLl:red", "red"],
  ["stylesheet overrides presentation", "rect { FILL:red }", "", "red"],
  ["inline overrides stylesheet", "rect { FILL:green }", "Fill:red", "red"],
  ["stylesheet importance overrides inline", "rect { FiLl:red !important }", "fill:green", "red"],
  ["inline importance overrides stylesheet", "#Shape { fill:green !important }", "FILL:red !important", "red"],
  ["specificity precedes order", "#Shape { FILL:red } rect { fill:green }", "", "red"],
  ["later stylesheet declaration wins", "rect { fill:green; FiLl:red }", "", "red"],
  ["later inline declaration wins", "", "fill:green; FILL:red", "red"],
  ["earlier important declaration wins", "", "FILL:red !important; fill:green", "red"],
  ["later equal important declaration wins", "", "FILL:green !important; fill:red !important", "red"],
])("matches ordinary property names without ASCII case: %s", (_label, sheet, inline, fill) => {
  const root = parseXml(`<svg><style>${sheet}</style><rect id="Shape" fill="blue" style="${inline}"/></svg>`);
  expect(svgStyles(root)(root.children[1]!, {})).toMatchObject({ fill });
});

test("normalizes user stylesheet properties before applying their cascade rank", () => {
  const root = parseXml('<svg><style>rect { fill:green !important }</style><rect fill="blue" style="fill:yellow !important"/></svg>');
  expect(svgStyles(root, "rect { FILL:red !important }")(root.children[1]!, {}).fill).toBe("red");
});

test("preserves custom properties, non-ASCII names, selectors, XML attributes and values", () => {
  const root = parseXml('<svg><rect id="Shape" class="Paint" FILL="blue" style="--Paint:RED; --paint:blue; FİLL:green; FILL:url(#Gradient)"/></svg>');
  const styles = svgStyles(root, '.Paint { STROKE:currentColor } .paint { stroke:red } #shape { fill:black !important } RECT { stroke:blue }');
  expect(styles(root.children[0]!, {})).toMatchObject({
    "--Paint": "RED",
    "--paint": "blue",
    "fİll": "green",
    FILL: "blue",
    fill: "url(#Gradient)",
    stroke: "currentColor",
  });
});
