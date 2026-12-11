import "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import type {CommandContext} from "safe-bash-contracts";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";
import {ExecutionContext} from "./execution.js";
import type {ConversionContext} from "./types.js";

const png = [...readZipArchiveEntries(readFileSync(new URL("./fixtures/rtf-sized-picture.docx", import.meta.url)))].find(([name]) => name.startsWith("word/media/"))![1];
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const source = (controls: string, picture = png) => encode(String.raw`{\rtf1 Before {\pict\pngblip\picw80\pich40${controls} ${Buffer.from(picture).toString("hex")}} after}`);

async function render(retained: boolean, input: Uint8Array, to: string, extra: ConversionContext = {}) {
  if (!retained) {
    const result = await convert([{bytes: input}], {from: "rtf", to}, extra);
    return result.kind === "text" ? encode(result.text) : result.bytes;
  }
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [], close = vi.fn(async () => {});
  // DOCX uses the compatibility reader; JSON/HTML must use caller-backed storage.
  const acquire = to === "docx" ? undefined : vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
  try {
    await convertToOutput([{bytes: input}], {from: "rtf", to}, {...extra, workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {chunks.push(bytes.slice());}, close, async abort() {}}});
    expect(close).toHaveBeenCalledOnce();
    return new Uint8Array(Buffer.concat(chunks));
  } catch (error) {expect(close).not.toHaveBeenCalled(); throw error;}
  finally {const calls = acquire?.mock.calls.length ?? 0; acquire?.mockRestore(); expect(calls).toBe(0); expect(await readFuseDirectory(fs, "/")).toEqual([]);}
}

function checkDocx(bytes: Uint8Array, width: number, height: number) {
  const entries = readZipArchiveEntries(bytes), xml = decode(entries.get("word/document.xml")!);
  expect(xml).toContain(`cx="${width}" cy="${height}"`);
  expect(xml).toContain("Before"); expect(xml).toContain("after");
  const media = [...entries].filter(([name]) => name.startsWith("word/media/"));
  expect(media).toHaveLength(1); expect(media[0]![1]).toEqual(png);
}

for (const retained of [false, true]) {
  it.each([
    {controls: String.raw`\picwgoal2880\pichgoal1440`, attrs: [["width", "144pt"], ["height", "72pt"]], width: 1828800, height: 914400},
    {controls: String.raw`\picwgoal1200\pichgoal600`, attrs: [["width", "60pt"], ["height", "30pt"]], width: 762000, height: 381000},
    {controls: String.raw`\picwgoal2880`, attrs: [["width", "144pt"]], width: 1828800, height: 914400},
    {controls: String.raw`\pichgoal1440`, attrs: [["height", "72pt"]], width: 1828800, height: 914400},
    {controls: String.raw`\picwgoal1\pichgoal3`, attrs: [["width", "0.05pt"], ["height", "0.15pt"]], width: 635, height: 1905},
    // Missing goals keep intrinsic sizing; picw/pich are pixel metadata, not display sizes.
    {controls: "", attrs: [], width: 1016000, height: 508000}
  ])(`preserves physical goals and media (retained=${retained}): $controls`, async ({controls, attrs, width, height}) => {
    const input = source(controls), json = JSON.parse(decode(await render(retained, input, "json")));
    expect(json.blocks).toEqual([{t: "Para", c: [
      {t: "Str", c: "Before"}, {t: "Space"}, {t: "Image", c: [["", [], attrs], [], ["rtf-picture-1.png", ""]]}, {t: "Space"}, {t: "Str", c: "after"}
    ]}]);
    const html = decode(await render(retained, input, "html"));
    for (const [name, value] of attrs) expect(html).toContain(`${name}:${value!.includes(".") ? value : value!.replace("pt", ".0pt")}`);
    checkDocx(await render(retained, input, "docx"), width, height);
    const document = await readDocument({bytes: input}, {from: "rtf"}, {});
    expect(document.resources).toEqual([{id: "rtf-picture-1.png", bytes: png}]);
    expect(document.blocks).toEqual(json.blocks);
  });
  it(`keeps goals local to each binary/hex picture (retained=${retained})`, async () => {
    const input = Uint8Array.from(String.raw`{\rtf1{\pict\jpegblip\picwgoal1440\pichgoal720\bin2 ` + "\xff\xd8" + String.raw`}{\pict\jpegblip ffd8}}`, char => char.charCodeAt(0));
    const json = JSON.parse(decode(await render(retained, input, "json")));
    expect(json.blocks).toEqual([{t: "Para", c: [
      {t: "Image", c: [["", [], [["width", "72pt"], ["height", "36pt"]]], [], ["rtf-picture-1.jpg", ""]]},
      {t: "Image", c: [["", [], []], [], ["rtf-picture-2.jpg", ""]]}
    ]}]);
  });
  it.each([String.raw`\picwgoal0`, String.raw`\pichgoal-1`, String.raw`\picwgoal`, String.raw`\pichgoal2147483648`])(
    `rejects invalid goals (retained=${retained}): %s`, async controls => {
      await expect(render(retained, source(controls), "json")).rejects.toMatchObject({code: "E_PARSE"});
    });
  it.each([String.raw`\picscalex50`, String.raw`\picscaley200`, String.raw`\piccropl1`, String.raw`\piccropr-1`, String.raw`\piccropt1`, String.raw`\piccropb1`])(
    `rejects unsupported crop and scale (retained=${retained}): %s`, async controls => {
      await expect(render(retained, source(String.raw`\picwgoal2880\pichgoal1440` + controls), "json")).rejects.toMatchObject({code: "E_CAPABILITY"});
    });
  it(`allows neutral crop/scale and preserves validation and limits (retained=${retained})`, async () => {
    const input = source(String.raw`\picwgoal2880\pichgoal1440\picscalex100\picscaley100\piccropl0\piccropr0\piccropt0\piccropb0`);
    checkDocx(await render(retained, input, "docx"), 1828800, 914400);
    await expect(render(retained, source(String.raw`\picwgoal2880`, png.subarray(0, 20)), "docx")).rejects.toMatchObject({code: "E_PARSE"});
    for (const to of ["json", "docx"]) {
      for (const limits of [{images: 0}, {resourceBytes: png.length - 1}, {layoutWork: 3199}, {outputBytes: 1}]) {
        await expect(render(retained, input, to, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
      }
      const controller = new AbortController();
      await expect(render(retained, input, to, {signal: controller.signal, yield: async () => {controller.abort();}})).rejects.toMatchObject({code: "E_CANCELLED"});
    }
  });
}

it.each([String.raw`\picwgoal2880\pichgoal1440`, String.raw`\picwgoal1200\pichgoal600`, String.raw`\picwgoal0`])(
  "converts goals through the CLI and preserves source/output atomicity: %s", async controls => {
    const fs = createMemoryFuseFileSystem(), input = source(controls), previous = encode("existing output");
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/output.docx", previous);
    const stderr = {write: vi.fn(async () => {})};
    const context: CommandContext = {command: "pandoc", args: ["/input.rtf", "-o", "/output.docx", "--fail-if-warnings"], cwd: "/", env: {}, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal, stdout: {write: vi.fn(async () => {})}, stderr};
    const invalid = controls === String.raw`\picwgoal0`;
    expect(await createPandocCommand().execute(context)).toEqual({exitCode: invalid ? 4 : 0});
    const output = await readFuseFile(fs, "/output.docx");
    if (invalid) expect(output).toEqual(previous);
    else {expect(stderr.write).not.toHaveBeenCalled(); const large = controls.includes("2880"); checkDocx(output, large ? 1828800 : 762000, large ? 914400 : 381000);}
    expect(await readFuseFile(fs, "/input.rtf")).toEqual(input);
    expect((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort()).toEqual(["input.rtf", "output.docx"]);
  });
