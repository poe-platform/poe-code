import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";
import reference from "./fixtures/svg-inline.json" with { type: "json" };

const namespace = ' xmlns="http://www.w3.org/2000/svg"';

test("svg_inline follows recorded upstream fragment and namespace semantics", async () => {
  expect(reference.svg).toContain("<?xml");
  expect(reference.svg).toContain("<!DOCTYPE");
  expect(reference.svg).toContain(namespace);
  expect(reference.inline.slice(reference.inline.indexOf("<g "))).toBe(
    reference.svg.slice(reference.svg.indexOf("<g "))
  );
  for (const prolog of ["<?xml", "<!DOCTYPE", "xmlns="])
    expect(reference.inline).not.toContain(prolog);
  // Layout geometry belongs to the existing renderer; inline changes the envelope only.
  const svg = new TextDecoder().decode(
    await renderGraph(reference.source, "svg", "dot", {}, settings({}))
  );
  const inline = new TextDecoder().decode(
    await renderGraph(reference.source, "svg_inline", "dot", {}, settings({}))
  );
  expect(svg).toContain(namespace);
  expect(inline).toBe(svg.replace(namespace, ""));
  expect(inline.startsWith("<svg ")).toBe(true);
  expect(inline.endsWith("</svg>")).toBe(true);
  for (const prolog of ["<?xml", "<!DOCTYPE", "xmlns="]) expect(inline).not.toContain(prolog);
  for (const title of ["G", "a", "b", "c"]) {
    expect(reference.inline).toContain(`<title>${title}</title>`);
    expect(inline).toContain(`<title>${title}</title>`);
  }
});

test("svg_inline enforces UTF-8 output limits at the exact boundary", async () => {
  const source = 'digraph { a [label="é🦋"] }';
  const expected = await renderGraph(source, "svg_inline", "dot", {}, settings({}));
  for (const maxOutputBytes of [0, expected.length - 1]) {
    await expect(
      renderGraph(source, "svg_inline", "dot", {}, settings({ limits: { maxOutputBytes } }))
    ).rejects.toThrow("output byte limit exceeded");
  }
  expect(
    await renderGraph(
      source,
      "svg_inline",
      "dot",
      {},
      settings({ limits: { maxOutputBytes: expected.length } })
    )
  ).toEqual(expected);
});

test("CLI selects inline SVG and leaves existing output intact on limit failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  for (const maxOutputBytes of [undefined, 1]) {
    let stderr = "";
    const result = await layoutCommand("dot", {
      limits: { ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) }
    }).execute({
      command: "dot",
      args: createCommandArguments(["-Tsvg_inline:svg:core", "-o", "/out"]).args,
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(reference.source),
      stdout: { async write() {} },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    if (maxOutputBytes === undefined) {
      expect(result.exitCode, stderr).toBe(0);
      expect(output).toContain("<svg ");
      expect(output).not.toContain("xmlns=");
      await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    } else {
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain("output byte limit exceeded");
      expect(output).toBe("keep");
    }
  }
});
