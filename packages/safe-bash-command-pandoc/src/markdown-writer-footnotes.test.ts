import {readFileSync} from "node:fs";
import {afterEach, expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument, writeDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";
import {ExecutionContext} from "./execution.js";
import type {ConversionOptions} from "./types.js";

const encode = (value: string) => new TextEncoder().encode(value);
const control = "Claim.[^evidence]\n\n[^evidence]: Verified by Ada.\n";
const rich = "First[^1] and second[^other], then first again[^1]. Literal \\[^1]. [Outside](https://example.com).\n\n- Item[^list]\n\nAfter.\n\n[^1]: Verified with *emphasis* and [link](https://example.com).\n\n    Second paragraph.\n\n[^other]: Distinct note.\n\n[^list]: List note.\n\n    - Nested item\n    - Another item\n";
const docx = readFileSync(new URL("./fixtures/footnote-provisional.docx", import.meta.url));
afterEach(() => vi.restoreAllMocks());

async function markdown(bytes: Uint8Array, options: ConversionOptions, retained: boolean, execution: Parameters<typeof convert>[2] = {}) {
  if (!retained) {
    const result = await convert([{bytes}], options, execution);
    if (result.kind !== "text") throw new Error("Expected Markdown");
    return result;
  }
  const fs = createMemoryFuseFileSystem();
  let text = "";
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Document collection forbidden"));
  try {
    const result = await convertToOutput([{bytes}], options, {...execution,
      workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    expect(acquire).not.toHaveBeenCalled();
    return {...result, text};
  } finally {
    acquire.mockRestore();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
}

for (const retained of [false, true]) {
  it.each(["markdown", "markdown+footnotes", "md", "gfm+footnotes"])(`round-trips note associations and formatting in %s (retained=${retained})`, async to => {
    const document = await readDocument({bytes: encode(rich)}, {from: "markdown"}, {});
    const wire = await writeDocument(document, {to: "json"}, {});
    if (wire.kind !== "text") throw new Error("Expected JSON");
    const bytes = encode(wire.text), original = bytes.slice();
    const result = await markdown(bytes, {from: "json", to, failIfWarnings: true}, retained);
    expect(result.diagnostics).toEqual([]);
    expect(Uint8Array.from(bytes)).toEqual(original);
    expect(result.text).toContain("[^1]: Verified with *emphasis*");
    expect(result.text).toContain("\n\n    Second paragraph.");
    expect(result.text).toContain("- Item[^4]");
    expect(result.text).toContain("[^2]: Distinct note.");
    expect(result.text).toContain("[^3]: Verified with *emphasis*");
    expect((await readDocument({bytes: encode(result.text)}, {from: to}, {})).blocks).toEqual(document.blocks);
  });

  it(`preserves Markdown and attached DOCX controls (retained=${retained})`, async () => {
    for (const [from, bytes] of [["markdown+footnotes", encode(control)], ["docx", docx]] as const) {
      const original = Uint8Array.from(bytes);
      const expected = await readDocument({bytes}, {from}, {});
      const wire = await writeDocument(expected, {to: "json"}, {});
      if (wire.kind !== "text") throw new Error("Expected JSON");
      const result = await markdown(retained && from === "docx" ? encode(wire.text) : bytes,
        {from: retained && from === "docx" ? "json" : from, to: "markdown", failIfWarnings: true}, retained);
      expect(result.diagnostics).toEqual([]);
      expect(result.text).toContain(from === "docx" ? "[^1]: Verified on 11 December 2026." : "[^1]: Verified by Ada.");
      expect((await readDocument({bytes: encode(result.text)}, {from: "markdown"}, {})).blocks).toEqual(expected.blocks);
      expect(Uint8Array.from(bytes)).toEqual(original);
    }
  });

  it(`retains the disabled-extension loss policy (retained=${retained})`, async () => {
    const options = {from: "markdown", to: "markdown-footnotes"};
    await expect(markdown(encode(control), options, retained)).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
    const projected = await markdown(encode(control), {...options, lossy: true}, retained);
    expect(projected.text).toBe("Claim.\n");
    expect(projected.diagnostics).toMatchObject([{code: "W_RAW_CONTENT", message: "Projected notes"}]);
    await expect(markdown(encode(control), {...options, lossy: true, failIfWarnings: true}, retained)).rejects.toMatchObject({code: "E_WARNINGS"});
  });
}

it.each(["markdown", "docx"])("preserves %s notes through the CLI and keeps strict failures atomic", async from => {
  const fs = createMemoryFuseFileSystem(), bytes = from === "docx" ? docx : encode(control);
  const path = `/input.${from}`;
  await writeFuseFile(fs, path, bytes);
  for (const to of ["markdown", "markdown+footnotes", "markdown-footnotes"]) {
    await writeFuseFile(fs, "/result.md", encode("KEEP"));
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc",
      args: ["-f", from, "-t", to, "--fail-if-warnings", path, "-o", "/result.md"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(stdout).toBe("");
    const output = await readFuseFile(fs, "/result.md");
    if (to === "markdown-footnotes") {
      expect(result.exitCode).toBe(2);
      expect(stderr).toContain("W_RAW_CONTENT");
      expect(new TextDecoder().decode(output)).toBe("KEEP");
    } else {
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect((await readDocument({bytes: output}, {from: "markdown"}, {})).blocks)
        .toEqual((await readDocument({bytes}, {from}, {})).blocks);
    }
    expect(await readFuseFile(fs, path)).toEqual(Uint8Array.from(bytes));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([path.slice(1), "result.md"].sort());
  }
});

it.each([false, true])("preserves nested notes and wrapping (retained=%s)", async retained => {
  const source = "Outer[^a] and other[^b].\n\n[^a]: First[^inner].\n\n[^b]: Second.\n\n[^inner]: Inner *note*.\n";
  const expected = await readDocument({bytes: encode(source)}, {from: "markdown"}, {});
  for (const options of [{}, {wrap: "auto" as const, columns: 12}, {eol: "crlf" as const}]) {
    const result = await markdown(encode(source), {from: "markdown", to: "markdown", ...options}, retained);
    expect(result.diagnostics).toEqual([]);
    expect(result.text).toContain("[^1]: First[^3].");
    expect(result.text).toContain("[^2]: Second.");
    expect(result.text).toContain(options.wrap === "auto" ? "[^3]: Inner\n    *note*." : "[^3]: Inner *note*.");
    const actual = await readDocument({bytes: encode(result.text)}, {from: "markdown"}, {});
    // Wrapping can introduce SoftBreaks, which HTML renders as whitespace.
    expect(await writeDocument(actual, {to: "html", wrap: "none"}, {}))
      .toEqual(await writeDocument(expected, {to: "html", wrap: "none"}, {}));
  }
});

it.each(["output", "references", "retained", "cancel"])("rejects %s failures before publishing footnotes and cleans backing storage", async mode => {
  const fs = createMemoryFuseFileSystem();
  const bytes = encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [
    {t: "Para", c: [{t: "Str", c: "Claim."}, {t: "Note", c: [{t: "Para", c: [{t: "Str", c: "note".repeat(4096)}]}]}]}
  ]}));
  const original = bytes.slice(), write = vi.fn(async () => {});
  const limits = mode === "output" ? {outputBytes: 64} : mode === "references" ? {references: 0} : mode === "retained" ? {retainedBytes: 64} : {};
  for (const retained of [false, true]) {
    const controller = new AbortController();
    const execution = {limits, signal: controller.signal, yield: async () => {if (mode === "cancel") controller.abort();},
      output: {write, async close() {}, async abort() {}}};
    const options = {from: "json", to: "markdown"};
    await expect(retained ? convertToOutput([{bytes}], options, {...execution, workingFiles: {fs, directory: "/", cacheBytes: 16384}})
      : convert([{bytes}], options, execution)).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
    expect(write).not.toHaveBeenCalled();
    expect(bytes).toEqual(original);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});
