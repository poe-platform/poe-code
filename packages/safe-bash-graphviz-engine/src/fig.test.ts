import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderGraph, settings } from "./index.js";
import { fig } from "./fig.js";
import reference from "./fixtures/fig-16.1.3.json" with { type: "json" };

function objects(output: string) {
  return output
    .split("\n")
    .filter((line) => ["1", "2", "3", "4"].includes(line[0]!))
    .map((line) => line.split(" ").filter(Boolean));
}

test.each(reference.cases)(
  "FIG preserves upstream object grammar: $source",
  async ({ source, output }) => {
    const actual = new TextDecoder().decode(
      await renderGraph(source, "fig", "dot", {}, settings({}))
    );
    expect(actual.startsWith("#FIG 3.2\n")).toBe(true);
    expect(actual).toContain("Portrait\nCenter\nInches\nLetter\n100.00\nSingle\n-2\n1200 2\n");
    expect(actual.endsWith("# end of FIG file\n")).toBe(true);
    expect(actual).not.toContain("<svg");
    // Layout coordinates differ between engines. Object types, style, depth,
    // closure and spline control counts follow the recorded upstream grammar.
    const signatures = (text: string) =>
      objects(text)
        .map((fields) => {
          for (const index of [4, 5]) {
            if (Number(fields[index]) >= 32)
              fields[index] = text
                .split("\n")
                .find((line) => line.startsWith(`0 ${fields[index]} `))!
                .split(" ")[2]!;
          }
          return fields;
        })
        .filter((fields) => fields[0] !== "4" && fields[0] !== "1200" && fields[6] !== "2")
        .map(
          (fields) => fields.slice(0, 10).join(" ") + (fields[0] === "1" ? "" : ` ${fields.at(-1)}`)
        )
        .sort();
    expect(signatures(actual)).toEqual(signatures(output));
    if (source.includes("Hello")) {
      expect(actual).toContain("#add8e6");
      const text = objects(actual).find((fields) => fields.at(-1) === "Hello\\001")!;
      expect(text.slice(0, 11)).toEqual(
        objects(output)
          .find((fields) => fields.at(-1) === "Hello\\001")!
          .slice(0, 11)
      );
    }
    const lines = actual.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const fields = lines[i]!.split(" ").filter(Boolean);
      if (fields[0] === "2" || fields[0] === "3") {
        const points = lines[++i]!.split(" ").filter(Boolean).map(Number);
        expect(points).toHaveLength(Number(fields.at(-1)) * 2);
        expect(points.every(Number.isSafeInteger)).toBe(true);
        if (fields[0] === "3") {
          const factors = lines[++i]!.split(" ").filter(Boolean).map(Number);
          expect(factors).toHaveLength(points.length / 2);
          expect(factors).toEqual([0, ...Array(factors.length - 2).fill(1), 0]);
        } else if (fields[1] === "3") expect(points.slice(-2)).toEqual(points.slice(0, 2));
      }
    }
    const neighbor = new TextDecoder().decode(
      await renderGraph(source, "svg", "dot", {}, settings({}))
    );
    expect(neighbor).toContain("<svg");
  }
);

test("FIG escapes text terminators, backslashes and UTF-8 without injecting objects", async () => {
  const output = new TextDecoder().decode(
    await renderGraph('graph { a [label="café\\\\001"] }', "fig", "dot", {}, settings({}))
  );
  expect(output).toContain("caf\\303\\251\\\\001\\001\n");
  expect(objects(output).filter((fields) => fields[0] === "4")).toHaveLength(1);
});

test("FIG stops before traversing a graph whose header exceeds its output allowance", () => {
  const graph = layoutGraph(parseDot("graph { a }"));
  Object.defineProperty(graph, "nodes", {
    get() {
      throw new Error("visited rejected graph");
    }
  });
  expect(() => fig(graph, 16)).toThrow("output byte limit exceeded");
});

test("FIG checks cancellation while serializing long escaped text", () => {
  const graph = layoutGraph(parseDot('graph { a [label="é🦋"] }'));
  graph.nodes[0]!.attributes.label = "é🦋\\001".repeat(220);
  let checkpoints = 0;
  const output = fig(graph, 16777216, () => {
    checkpoints++;
  });
  const bytes = new TextEncoder().encode(output).length;
  expect(fig(graph, bytes)).toBe(output);
  expect(() => fig(graph, bytes - 1)).toThrow("output byte limit exceeded");
  const stop = Math.floor(checkpoints / 2);
  let calls = 0;
  const reason = new Error("owner cancelled FIG");
  expect(() =>
    fig(graph, 16777216, () => {
      if (++calls === stop) throw reason;
    })
  ).toThrow(reason);
  expect(calls).toBe(stop);
});

test("FIG scales physical coordinates with size and device DPI", async () => {
  const source = 'graph { a [shape=box,fixedsize=true,width=1,height=0.5,label=""] }';
  const width = async (attributes: Record<string, string>) => {
    const output = new TextDecoder().decode(
      await renderGraph(source, "fig", "dot", { graph: attributes }, settings({}))
    );
    const lines = output.split("\n");
    const index = lines.findIndex((line) => line.startsWith("2 3 ") && line.split(" ")[6] === "1");
    const values = lines[index + 1]!.split(" ").filter(Boolean).map(Number);
    const xs = values.filter((_, i) => i % 2 === 0);
    return Math.max(...xs) - Math.min(...xs);
  };
  expect(await width({})).toBe(1440);
  expect(await width({ dpi: "720" })).toBe(720);
  expect(await width({ resolution: "720" })).toBe(720);
  expect(await width({ size: "0.5,0.25" })).toBeLessThan(720);
});

test("FIG rejects coordinates outside its signed integer grammar", () => {
  const graph = layoutGraph(parseDot("graph { a }"));
  graph.attributes.dpi = "1e12";
  expect(() => fig(graph, 16777216)).toThrow("FIG coordinate limit exceeded");
});
