import { expect, it } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readXlsxDifferentialFill, readXlsxDifferentialFontColor, readXlsxStyles } from "./xlsx-styles.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 10000 } };
function metadata(node: XmlElement): MetadataNode {
  return { name: node.localName, namespace: node.namespace, attributes: Object.fromEntries(node.attributes.map(a => [a.name, a.value])), text: node.text, children: node.children.map(metadata) };
}
function rgb(color: string): number[] { return color.split(":").map(channel => parseInt(channel, 16) / 257); }

async function colors(attributes: string, theme?: XmlElement): Promise<number[][]> {
  const { cells: styles } = await readXlsxStyles(parseXml(`<styleSheet xmlns="${ns}">
    <fonts><font><color ${attributes}/></font></fonts>
    <fills><fill><patternFill patternType="solid"><fgColor ${attributes}/><bgColor ${attributes}/></patternFill></fill></fills>
    <borders><border><left style="thin"><color ${attributes}/></left></border></borders>
    <cellXfs><xf fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`), theme, context);
  const style = metadataNode(styles[0]!.style.gnumeric)!;
  const border = style.children.find(n => n.name === "StyleBorder")!.children[0]!;
  const differential = readXlsxDifferentialFill(metadata(parseXml(`<dxf xmlns="${ns}"><fill><patternFill><bgColor ${attributes}/></patternFill></fill></dxf>`)), theme && metadata(theme));
  const foreground = readXlsxDifferentialFontColor(metadata(parseXml(`<dxf xmlns="${ns}"><font><color ${attributes}/></font></dxf>`)), theme && metadata(theme));
  return [foreground!, style.attributes.Fore!, style.attributes.Back!, style.attributes.PatternColor!, border.attributes.Color!, String(differential.Back)].map(rgb);
}

// Midpoints of all six hue sectors exercise rising and falling RGB channels.
for (const [base, lighter, darker] of [
  ["FF8000", [255, 191, 128], [128, 64, 0]],
  ["80FF00", [191, 255, 128], [64, 128, 0]],
  ["00FF80", [128, 255, 191], [0, 128, 64]],
  ["0080FF", [128, 191, 255], [0, 64, 128]],
  ["8000FF", [191, 128, 255], [64, 0, 128]],
  ["FF0080", [255, 128, 191], [128, 0, 64]]
] as const) for (const [tint, expected] of [[0.5, lighter], [-0.5, darker], [1, [255, 255, 255]], [-1, [0, 0, 0]]] as const) {
  it(`preserves hue for ${base} with tint ${tint} in fonts, fills, borders and differential fills`, async () => {
    for (const actual of await colors(`rgb="FF${base}" tint="${tint}"`)) expect(actual).toEqual(expected);
  });
}

for (const [base, tint, expected] of [
  ["4472C4", 0, [68, 114, 196]], ["70AD47", 0, [112, 173, 71]],
  ["808080", 0, [128, 128, 128]], ["808080", 0.5, [191, 191, 191]], ["808080", -0.5, [63, 63, 63]],
  ["000000", 0.5, [127, 127, 127]], ["FFFFFF", -0.5, [127, 127, 127]]
] as const) it(`preserves zero tint and grayscale: ${base}, ${tint}`, async () => {
  for (const actual of await colors(`rgb="FF${base}" tint="${tint}"`)) expect(actual).toEqual(expected);
});

// Office 2013 colors and tint from Apache POI's 61060-conditional-number-formatting.xlsx.
const theme = parseXml('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:accent5><a:srgbClr val="4472C4"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6></a:clrScheme></a:themeElements></a:theme>');
for (const [index, expected] of [[8, [218, 227, 243]], [9, [226, 240, 217]]] as const) {
  it(`keeps Office 2013 accent ${index - 3} within two RGB levels of the native PDF`, async () => {
    for (const actual of await colors(`theme="${index}" tint="0.79998168889431442"`, theme)) {
      // The existing 0..240 integer HSL conversion can differ by two RGB levels.
      actual.forEach((channel, i) => expect(Math.abs(channel - expected[i]!)).toBeLessThanOrEqual(2));
    }
  });
}
