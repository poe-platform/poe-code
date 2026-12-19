import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Graphviz 16.1.3 (@viz-js/viz 3.32.0) default records, independent of layout.
test.each(["ismap", "imap", "imap_np"])(
  "%s retains the graph default record across DPI settings",
  async (format) => {
    for (const dpi of [72, 96, 144]) {
      const source = `digraph Places {
      graph [dpi=${dpi},label="Graph",URL="/home",tooltip="Visit \\G"];
      a [shape=box,URL="/a"];
    }`;
      const output = new TextDecoder().decode(
        await renderGraph(source, format, "neato", {}, settings({}))
      );
      expect(output.split("\n").filter((line) => line.startsWith("default "))).toEqual([
        format === "ismap" ? "default /home Places" : "default /home"
      ]);
      const region = output
        .split("\n")
        .find((line) => line.startsWith(format === "ismap" ? "rectangle " : "rect "))!;
      const coordinates =
        format === "ismap"
          ? region
              .split(" ")
              .slice(1, 3)
              .map((point) => point.slice(1, -1).split(",").map(Number))
          : region
              .split(" ")
              .slice(2)
              .map((point) => point.split(",").map(Number));
      // The 54-point box stays scaled to the requested DPI.
      expect(coordinates[1]![0]! - coordinates[0]![0]!).toBeCloseTo((54 * dpi) / 72, 0);
    }
  }
);

test("ismap counts the graph name in its output budget and preserves cancellation", async () => {
  const source = 'digraph "Café" { graph [URL="/home"]; a }';
  const output = await renderGraph(source, "ismap", "neato", {}, settings({}));
  expect(new TextDecoder().decode(output)).toBe("default /home Café\n");
  await expect(
    renderGraph(
      source,
      "ismap",
      "neato",
      {},
      settings({
        limits: { maxOutputBytes: output.length - 1 }
      })
    )
  ).rejects.toThrow("output byte limit exceeded");
  expect(
    await renderGraph(
      source,
      "ismap",
      "neato",
      {},
      settings({
        limits: { maxOutputBytes: output.length }
      })
    )
  ).toEqual(output);
  const reason = new Error("cancelled map");
  await expect(
    renderGraph(source, "ismap", "neato", {}, settings({}), AbortSignal.abort(reason))
  ).rejects.toBe(reason);
});

test("ismap keeps graph names on one line and supplies the anonymous name", async () => {
  for (const [source, name] of [
    ['digraph "North\nSouth\rEast" { URL="/home" }', "North South East"],
    ['digraph { URL="/home" }', "G"]
  ]) {
    const output = await renderGraph(source!, "ismap", "neato", {}, settings({}));
    expect(new TextDecoder().decode(output)).toBe(`default /home ${name}\n`);
  }
});
