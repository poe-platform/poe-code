import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderGraph, settings } from "./index.js";
import { pic } from "./vector-output.js";
import reference from "./fixtures/pic.json" with { type: "json" };

for (const recorded of reference.cases) {
  test(`PIC matches recorded page and primitive conventions: ${recorded.source}`, async () => {
    const output = new TextDecoder().decode(
      await renderGraph(recorded.source, "pic", "dot", {}, settings({}))
    );
    expect(output).toContain(recorded.page + "\n");
    expect(output.endsWith("]\n.PE\n.ps \\n(.S\n.ft \\n(DF\n")).toBe(true);
    const lines = output.split("\n");
    const ellipses = lines.filter((line) => line.startsWith("ellipse"));
    expect(ellipses).toHaveLength(recorded.ellipses.length);
    for (const [i, expected] of recorded.ellipses.entries()) {
      const tokens = (line: string) =>
        line
          .replaceAll("(", "")
          .replaceAll(")", "")
          .replaceAll(",", " ")
          .replaceAll(";", "")
          .split(" ");
      const actual = tokens(ellipses[i]!);
      tokens(expected).forEach((token, j) => {
        if (Number.isFinite(Number(token))) expect(Number(actual[j])).toBeCloseTo(Number(token), 3);
        else expect(actual[j]).toBe(token);
      });
    }
    for (const line of [...recorded.fonts, ...recorded.sizes]) expect(lines).toContain(line);
    const polygons = lines.filter(
      (line) => line.startsWith("move to ") && line.includes("; line to ")
    );
    expect(polygons).toHaveLength(recorded.polygons.length);
    // Polygon start corners and winding may differ; the recorded chain's bounds agree.
    if (recorded.source.startsWith("digraph")) {
      expect(
        polygons.some((line) =>
          ["(4, 184)", "(76, 184)", "(76, 148)", "(4, 148)"].every((point) => line.includes(point))
        )
      ).toBe(true);
    }
    const splines = lines.filter((line) => line.includes("; spline to "));
    expect(splines).toHaveLength(recorded.splines.length);
    for (const [i, line] of splines.entries()) {
      expect(line.split("; spline to ")).toHaveLength(
        recorded.splines[i]!.split("; spline to ").length
      );
    }
  });
}

test("PIC escapes labels and omits invisible shapes", async () => {
  const source =
    'graph { a [label="quote \\" slash \\\\",fontname="Times-Bold"]; b [style=invis,label="hidden"] }';
  const output = new TextDecoder().decode(
    await renderGraph(source, "pic", "dot", {}, settings({}))
  );
  expect(output).toContain('"quote \\(dq slash \\e" at (');
  expect(output).toContain(".ft B\n");
  expect(output).not.toContain("hidden");
});

test("PIC checks output before traversing and propagates serialization cancellation", () => {
  const graph = layoutGraph(parseDot("graph { a }"));
  const reason = new Error("cancel PIC");
  expect(() =>
    pic(graph, 16777216, () => {
      throw reason;
    })
  ).toThrow(reason);
  Object.defineProperty(graph, "nodes", {
    get() {
      throw new Error("visited rejected graph");
    }
  });
  expect(() => pic(graph, 16)).toThrow("output byte limit exceeded");
});
