import image from "@poe-code/image-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, renderGraph, settings } from "./index.js";

// Recorded Graphviz X11 values, independent of the generic CSS palette.
const colors = [["lightblue", "#add8e6"], ["green", "#00ff00"], ["blue", "#0000ff"]] as const;
const cases = [
  (color: string) => `a[style=filled,fillcolor="${color}"]`,
  (color: string) => `a[color="${color}"]`,
  (color: string) => `a[fontcolor="${color}"]`,
  (color: string) => `a -> b[color="${color}",dir=both,label="edge",decorate=true]`,
  (color: string) => `a -> b[label="edge",headlabel="head",taillabel="tail",fontcolor="${color}"]`
];

test("generic images retain CSS green outside Graphviz", async () => {
  const pixel = await image({ create: { width: 1, height: 1, channels: 3, background: "green" } })
    .raw().toBuffer();
  expect([...pixel]).toEqual([0, 128, 0]);
});

for (const layout of ["dot", "neato"] as const) {
  for (const format of ["png", "webp"]) {
    test.each(colors)(`${layout} ${format} resolves node and edge color %s`, async (name, literal) => {
      for (const body of cases) {
        const actual = await renderGraph(`digraph { ${body(name)} }`, format, layout, {}, settings({}));
        const expected = await renderGraph(`digraph { ${body(literal)} }`, format, layout, {}, settings({}));
        expect(await image(actual).ensureAlpha().raw().toBuffer(), body(name))
          .toEqual(await image(expected).ensureAlpha().raw().toBuffer());
      }
    });

    test(`${layout} ${format} resolves the default fill and retains unfilled nodes`, async () => {
      const render = (attributes: string) => renderGraph(`digraph { a[${attributes}] }`, format, layout, {}, settings({}));
      const filled = await render("style=filled");
      expect(filled).toEqual(await render('style=filled,fillcolor="#d3d3d3"'));
      const unfilled = await render("");
      expect(unfilled).toEqual(await render('fillcolor="#d3d3d3"'));
      expect(filled).not.toEqual(unfilled);
    });
  }
}

test.each(["dot", "neato"])("%s preserves existing output on a genuine raster failure", async layout => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing image");
  await writeFuseFile(fs, "/g.png", original);
  let stderr = "";
  const result = await layoutCommand(layout, { limits: { maxPixels: 1 } }).execute({
    command: layout,
    args: createCommandArguments(["-Tpng", "-o", "/g.png"]).args,
    cwd: "/",
    env: {},
    fs,
    stdin: toByteSource("digraph { a[style=filled] }"),
    stdout: { async write() { throw new Error("Unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toContain("pixel limit exceeded");
  expect(await readFuseFile(fs, "/g.png")).toEqual(original);
});
