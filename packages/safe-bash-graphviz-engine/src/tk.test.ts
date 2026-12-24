import { expect, test } from "vitest";
import { Color } from "@kurkle/color";
import { layoutGraph, parseDot, renderGraph, settings } from "./index.js";
import { tk } from "./tk.js";
import reference from "./fixtures/tk-16.1.3.json" with { type: "json" };

function commands(output: string) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("$c create "))
    .map((line) => {
      const tokens = line.split(" ");
      const start = tokens.findIndex(
        (token) => token.startsWith("-") && !Number.isFinite(Number(token))
      );
      const coordinates = tokens.slice(3, start).map(Number);
      expect(coordinates.every(Number.isFinite)).toBe(true);
      expect(coordinates.length % 2).toBe(0);
      let options = tokens
        .slice(start)
        .join(" ")
        .replaceAll(/0x[0-9a-f]+/g, "ID")
        .replaceAll(/-text \{([^{}]*)\}/g, '-text "$1"')
        .replaceAll(/ -font \{"([^"]*)" (\d+)\}/g, ' -font [list "$1" $2]')
        .replaceAll(/ +/g, " ");
      options = options.replaceAll(
        /(-fill|-outline) ([^ ]+)/g,
        (_, flag: string, value: string) => {
          if (value === '""' || value === "transparent") return `${flag} ""`;
          const { r, g, b } = new Color(value).rgb;
          return `${flag} #${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
        }
      );
      return { kind: tokens[2], coordinates, options };
    });
}

for (const recorded of reference.cases) {
  test(`TK matches recorded canvas primitives and options: ${recorded.source}`, async () => {
    const actual = commands(
      new TextDecoder().decode(await renderGraph(recorded.source, "tk", "dot", {}, settings({})))
    );
    const expected = commands(recorded.output);
    // The shared layout has its own metrics, routing and paint order. Compare
    // actual Tk grammar and styling, not native coordinates or pointer IDs.
    const semantics = (items: typeof actual) =>
      items.map(({ kind, options }) => `${kind} ${options}`).sort();
    expect(semantics(actual)).toEqual(semantics(expected));
    if (recorded.source.startsWith("digraph")) {
      const boxes = (items: typeof actual) =>
        items.filter(({ options }) => options.includes("{1nodeID}"));
      for (const [i, box] of boxes(actual).entries()) {
        const xs = box.coordinates.filter((_, i) => i % 2 === 0);
        const ys = box.coordinates.filter((_, i) => i % 2 === 1);
        const upstream = boxes(expected)[i]!;
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(96, 2);
        expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(48, 2);
        expect(Math.min(...xs)).toBeCloseTo(
          Math.min(...upstream.coordinates.filter((_, i) => i % 2 === 0)),
          1
        );
      }
    }
  });
}

test("TK quotes Tcl substitution, unmatched braces, Unicode and multiline text literally", async () => {
  const graph = layoutGraph(parseDot('graph { a [label="safe"] }'));
  graph.nodes[0]!.attributes.label = 'é🦋 } {$c [error injected] " \\';
  graph.nodes[0]!.attributes.fontname = "custom $c [error font]";
  const output = tk(graph, 16777216);
  expect(output).toContain('-text "é🦋 } {\\$c \\[error injected\\] \\" \\\\"');
  expect(output).toContain('-font [list "custom \\$c \\[error font\\]" 14]');
  const bytes = new TextEncoder().encode(output).length;
  expect(tk(graph, bytes)).toBe(output);
  expect(() => tk(graph, bytes - 1)).toThrow("output byte limit exceeded");
  expect(
    new TextDecoder().decode(
      await renderGraph('graph {a [style=invis,label="hidden"]}', "tk", "dot", {}, settings({}))
    )
  ).not.toContain("hidden");
});

test("TK scales coordinates with dpi and fonts with the size scale", () => {
  const graph = layoutGraph(parseDot('graph {a [label="hello"]}'));
  const original = commands(tk(graph, 16777216));
  graph.attributes.dpi = "192";
  const doubled = commands(tk(graph, 16777216));
  const oval = original.find((c) => c.kind === "oval")!;
  const scaled = doubled.find((c) => c.kind === "oval")!;
  scaled.coordinates.forEach((value, i) => expect(value).toBeCloseTo(oval.coordinates[i]! * 2, 2));
  expect(doubled.find((c) => c.kind === "text")!.options).toBe(
    original.find((c) => c.kind === "text")!.options
  );
});

test("TK stops before traversing rejected output and propagates cancellation and memory refusal", () => {
  const graph = layoutGraph(parseDot("digraph {a -> b}"));
  let checkpoints = 0;
  tk(graph, 16777216, () => {
    checkpoints++;
  });
  const stop = Math.floor(checkpoints / 2);
  const reason = new Error("owner stopped TK");
  let calls = 0;
  expect(() =>
    tk(graph, 16777216, () => {
      if (++calls === stop) throw reason;
    })
  ).toThrow(reason);
  expect(calls).toBe(stop);
  expect(() =>
    tk(graph, 16777216, undefined, () => {
      throw reason;
    })
  ).toThrow(reason);
  Object.defineProperty(graph, "nodes", {
    get() {
      throw new Error("visited rejected graph");
    }
  });
  expect(() => tk(graph, 16)).toThrow("output byte limit exceeded");
});
