import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderGraph, settings } from "./index.js";
import { pov } from "./pov.js";
import reference from "./fixtures/pov-16.1.3.json" with { type: "json" };

function primitives(output: string) {
  const lines = output.split("\n").map((line) => line.trim());
  return lines
    .flatMap((line, index) => {
      if (
        !["sphere_sweep {", "polygon {", "torus {", "sphere {", "text {"].some((prefix) =>
          line.startsWith(prefix)
        )
      )
        return [];
      const end = lines.indexOf("}", index);
      const block = lines.slice(index, end);
      const kind = line.split(" ")[0]!;
      return [
        {
          kind,
          spline: kind === "sphere_sweep" ? block[1] : undefined,
          count:
            kind === "sphere_sweep"
              ? Number(block[2]!.slice(0, -1))
              : kind === "polygon"
                ? Number(line.split(" ")[2]!.slice(0, -1))
                : undefined,
          z: Number(
            block
              .find((value) => value.startsWith("translate"))
              ?.split(",")
              .at(-1)
              ?.split(">")[0]
          ),
          pigment: block
            .find((value) => value.startsWith("pigment"))
            ?.split(/\s+/)
            .join("")
        }
      ];
    })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test.each(reference.cases)(
  "POV follows recorded Graphviz 16.1.3 scene primitives: $source",
  async ({ source, output }) => {
    const actual = new TextDecoder().decode(
      await renderGraph(source, "pov", "dot", {}, settings({}))
    );
    expect(actual.startsWith(output.slice(0, output.indexOf("//*** begin_graph")))).toBe(true);
    expect(actual).toContain("camera {");
    expect(actual).toContain("right x * image_width / image_height");
    expect(actual).toContain("fog_type 2");
    expect(actual).toContain("light_source { <1500,3000,-2500> color White }");
    expect(actual.endsWith("//*** end_page\n//*** end_graph\n")).toBe(true);
    expect(actual).not.toContain("<svg");
    // The portable layout differs; compare grammar, control counts, depth and pigment.
    expect(primitives(actual)).toEqual(primitives(output));
    if (source.includes("Hello")) {
      expect(actual).toContain('ttf "timrom.ttf",');
      expect(actual).toContain('"Hello", 0.250, 0.000');
    }
    const svg = await renderGraph(source, "svg", "dot", {}, settings({}));
    expect(new TextDecoder().decode(svg)).toContain("<svg");
  }
);

test("POV escapes label quotes, backslashes and Unicode as literal text", async () => {
  const actual = new TextDecoder().decode(
    await renderGraph(
      'graph { a [label="café \\"quote\\" \\\\path"] }',
      "pov",
      "dot",
      {},
      settings({})
    )
  );
  expect(actual).toContain('"café \\"quote\\" \\\\path", 0.250, 0.000');
  expect(primitives(actual).filter((object) => object.kind === "text")).toHaveLength(1);
});

test("POV checks UTF-8 output bounds and cancellation while escaping text", () => {
  const graph = layoutGraph(parseDot('graph { a [label="é🦋"] }'));
  graph.nodes[0]!.attributes.label = 'é🦋"\\'.repeat(220);
  let checkpoints = 0;
  const output = pov(graph, 16777216, () => {
    checkpoints++;
  });
  const bytes = new TextEncoder().encode(output).length;
  expect(pov(graph, bytes)).toBe(output);
  expect(() => pov(graph, bytes - 1)).toThrow("output byte limit exceeded");
  const reason = new Error("owner cancelled POV");
  let calls = 0;
  expect(() =>
    pov(graph, 16777216, () => {
      if (++calls === Math.floor(checkpoints / 2)) throw reason;
    })
  ).toThrow(reason);
});

test("POV refuses a tiny output allowance before traversing geometry", () => {
  const graph = layoutGraph(parseDot("graph { a }"));
  Object.defineProperty(graph, "nodes", {
    get() {
      throw new Error("visited rejected graph");
    }
  });
  expect(() => pov(graph, 16)).toThrow("output byte limit exceeded");
});

test("POV scales its 72-DPI geometry with DPI, resolution and requested size", async () => {
  const source = 'graph { a [shape=box,fixedsize=true,width=1,height=0.5,label=""] }';
  for (const [attributes, scale] of [
    [{}, 1],
    [{ dpi: "144" }, 2],
    [{ resolution: "36" }, 0.5]
  ] as const) {
    const output = new TextDecoder().decode(
      await renderGraph(source, "pov", "dot", { graph: attributes }, settings({}))
    );
    expect(output).toContain(`scale <${scale.toFixed(3)}, ${scale.toFixed(3)}, 1.000>`);
  }
  const output = new TextDecoder().decode(
    await renderGraph(source, "pov", "dot", { graph: { size: "0.5,0.25" } }, settings({}))
  );
  const scale = Number(output.split("scale <").at(-1)!.split(",")[0]);
  expect(scale).toBeGreaterThan(0);
  expect(scale).toBeLessThan(0.5);
});
