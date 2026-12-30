import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Attr, Inline} from "./ast-types.js";

const attr: Attr = ["", [], []];
const str = (c: string): Inline => ({t: "Str", c});
const image = (label: Inline[], title = "Title", source = "picture.png"): Inline => ({t: "Image", c: [attr, label, [source, title]]});
const json = (node: Inline) => JSON.stringify({
  "pandoc-api-version": [1, 23, 1, 2], meta: {},
  blocks: [{t: "Para", c: [str("before"), {t: "Space"}, node, {t: "Space"}, str("after")]}],
});

// Native Pandoc 3.11/3.15 plain projection; only a single Str equal to the
// source is suppressed, not formatted labels with the same rendered text.
const cases: {name: string; node: Inline; label: string}[] = [
  {name: "alt", node: image([str("alt")], ""), label: "[alt]"},
  {name: "title", node: image([str("alt")]), label: "[alt]"},
  {name: "empty", node: image([], ""), label: "[]"},
  {name: "empty with title", node: image([]), label: "[]"},
  {name: "source label", node: image([str("picture.png")]), label: "[]"},
  {name: "formatted source label", node: image([{t: "Emph", c: [str("picture.png")]}]), label: "[picture.png]"},
  {name: "split source label", node: image([str("picture"), str(".png")]), label: "[picture.png]"},
  {name: "rich label", node: image([{t: "Strong", c: [{t: "Emph", c: [str("bold")]}]}, {t: "Space"}, {t: "Code", c: [attr, "tail"]}]), label: "[bold tail]"},
  {name: "link control", node: {t: "Link", c: [attr, [str("picture.png")], ["picture.png", "Title"]]}, label: "picture.png"},
  {name: "text control", node: str("alt"), label: "alt"},
  {name: "long source label", node: image([str("字".repeat(5000))], "", "字".repeat(5000)), label: "[]"},
  {name: "long different source", node: image([str("a".repeat(5000))], "", "a".repeat(4999) + "b"), label: `[${"a".repeat(5000)}]`},
];

for (const mode of ["memory", "retained", "cli"]) {
  it.each(cases)(`preserves plain image $name (${mode})`, async ({node, label}) => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(json(node)), original = bytes.slice();
    const options = {from: "json", to: "plain", wrap: "none" as const};
    const expected = `before ${label} after\n`;
    let output = "", stderr = "";
    const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, close: vi.fn(), abort: vi.fn()};
    try {
      if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
      else if (mode === "retained") {
        expect(await convertToOutput([{chunks: [bytes.subarray(0, 100), bytes.subarray(100)]}], options, {
          workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink,
        })).toMatchObject({diagnostics: []});
        expect(output).toBe(expected);
        expect(sink.close).toHaveBeenCalledOnce();
        expect(sink.abort).not.toHaveBeenCalled();
      } else {
        expect(await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-tplain", "--wrap=none"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        })).toEqual({exitCode: 0});
        expect(stderr).toBe("");
        expect(output).toBe(expected);
      }
      expect(bytes).toEqual(original);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}

for (const retained of [false, true]) {
  it.each(["markdown", "commonmark"])(`renders source images with wrapping (retained=${retained}, %s)`, async from => {
    for (const wrap of ["none", "auto", "preserve"] as const) {
      const fs = createMemoryFuseFileSystem();
      const bytes = new TextEncoder().encode('before ![bold tail](picture.png "Title") after');
      const options = {from, to: "plain", wrap, columns: 18};
      const expected = wrap === "auto" ? "before [bold tail]\nafter\n" : "before [bold tail] after\n";
      let output = "";
      try {
        if (retained) {
          await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/"}, output: {
            async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {},
          }});
          expect(output).toBe(expected);
        } else expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    }
  });

  it(`counts image brackets toward output limits (retained=${retained})`, async () => {
    const expected = "before [字] after\n";
    for (const delta of [-1, 0]) {
      const fs = createMemoryFuseFileSystem();
      const write = vi.fn(), close = vi.fn(), abort = vi.fn();
      const context = {limits: {outputBytes: new TextEncoder().encode(expected).length + delta}, output: {write, close, abort}};
      const options = {from: "json", to: "plain", wrap: "none" as const};
      const bytes = new TextEncoder().encode(json(image([str("字")], "ignored title".repeat(1000))));
      try {
        const conversion = retained
          ? convertToOutput([{bytes}], options, {...context, workingFiles: {fs, directory: "/"}})
          : convert([{bytes}], options, context);
        if (delta < 0) {
          await expect(conversion).rejects.toMatchObject({code: "E_LIMIT"});
          expect(write).not.toHaveBeenCalled();
          expect(close).not.toHaveBeenCalled();
        } else {
          await expect(conversion).resolves.toMatchObject({diagnostics: []});
          expect(close).toHaveBeenCalledOnce();
          expect(write.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe(expected);
        }
        expect(abort).not.toHaveBeenCalled();
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally {await fs.destroy();}
    }
  });
}
