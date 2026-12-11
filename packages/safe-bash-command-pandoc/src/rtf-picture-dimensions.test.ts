import "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import type {CommandContext} from "safe-bash-contracts";
import {createPandocCommand} from "./command.js";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import type {Attr} from "./ast-types.js";
import type {ConversionContext} from "./types.js";

const docx = readFileSync(new URL("./fixtures/rtf-sized-picture.docx", import.meta.url));
const png = [...readZipArchiveEntries(docx)].find(([name]) => name.startsWith("word/media/"))![1];
const segment = (marker: number, data: number[]) => [255, marker, (data.length + 2) >>> 8, (data.length + 2) & 255, ...data];
const jpeg = Uint8Array.from([255, 216,
  ...segment(219, [0, ...Array<number>(64).fill(16)]),
  ...segment(192, [8, 0, 1, 0, 8, 1, 1, 0x11, 0]),
  ...segment(196, [0, 1, ...Array<number>(15).fill(0), 1, 16, 1, ...Array<number>(15).fill(0), 0]),
  ...segment(218, [1, 1, 0, 0, 63, 0]), 0x5f, 255, 217]);
const encode = (text: string) => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
function input(attr: Attr, title = "") {
  return {bytes: encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [
    {t: "Para", c: [{t: "Image", c: [attr, [{t: "Str", c: "Rectangle"}], ["picture", title]]}]}
  ]}))};
}
async function render(retained: boolean, source: ReturnType<typeof input>, bytes = png, extra: ConversionContext = {}) {
  const options = {from: "json", to: "rtf"}, context = {resources: {async resolve() {return bytes;}}, ...extra};
  if (!retained) {
    const result = await convert([source], options, context);
    if (result.kind !== "text") throw new Error("Expected RTF");
    return result.text;
  }
  const fs = createMemoryFuseFileSystem(), close = vi.fn(async () => {});
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
  let text = "";
  try {
    await convertToOutput([source], options, {...context, workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, close, async abort() {}}});
    expect(close).toHaveBeenCalledOnce();
    return text;
  } catch (error) {expect(close).not.toHaveBeenCalled(); throw error;}
  finally {expect(acquire).not.toHaveBeenCalled(); acquire.mockRestore(); expect(await readFuseDirectory(fs, "/")).toEqual([]);}
}

for (const retained of [false, true]) {
  it.each([
    {attrs: [["width", "2.0in"], ["height", "1.0in"]], w: 2880, h: 1440},
    {attrs: [["width", "2in"]], w: 2880, h: 1440},
    {attrs: [["height", "1in"]], w: 2880, h: 1440},
    {attrs: [["width", "5.08cm"], ["height", "25.4mm"]], w: 2880, h: 1440},
    {attrs: [["width", "144pt"], ["height", "96px"]], w: 2880, h: 1440},
    {attrs: [["width", "1pt"]], w: 20, h: 10},
    {attrs: [["width", "1in"], ["height", "1in"]], w: 1440, h: 1440},
    {attrs: [], w: 1200, h: 600}
  ])(`preserves PNG display dimensions (retained=${retained}): $attrs`, async ({attrs, w, h}) => {
    const output = await render(retained, input(["", [], attrs as [string, string][]]));
    expect(output).toContain(`\\pngblip\\picw80\\pich40\\picwgoal${w}\\pichgoal${h} ${hex(png)}}`);
  });
  it.each([[["width", "2in"], ["height", "1in"]], [["width", "2in"]], [["height", "1in"]]].map(attrs => ({attrs})))(
    `preserves JPEG bytes and sizing (retained=${retained}): %j`, async ({attrs}) => {
      const output = await render(retained, input(["", [], attrs as [string, string][]]), jpeg);
      const widthOnly = attrs.length === 1 && attrs[0]![0] === "width";
      const heightOnly = attrs.length === 1 && attrs[0]![0] === "height";
      expect(output).toContain(`\\jpegblip\\picw8\\pich1\\picwgoal${heightOnly ? 11520 : 2880}\\pichgoal${widthOnly ? 360 : 1440} ${hex(jpeg)}}`);
    });
  it.each(["", "50%", "2em", "2", "0in", "-1in", "NaNin", "Infinityin", "1e20in", "0.000001in", "2000000in"])(
    `rejects invalid/unrepresentable sizes (retained=${retained}): %s`, async value => {
      await expect(render(retained, input(["", [], [["width", value]]]))).rejects.toMatchObject({code: "E_OPTION"});
    });
  it.each<Attr>([["id", [], []], ["", ["class"], []], ["", [], [["style", "width:2in"]]], ["", [], [["width", "1in"], ["width", "2in"]]]])(
    `rejects unrelated or duplicate attributes (retained=${retained}): %j`, async (...attr) => {
      await expect(render(retained, input(attr))).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
    });
  it(`rejects titles, corrupt pictures and limits with dimensions (retained=${retained})`, async () => {
    const source = input(["", [], [["width", "2in"]]]);
    await expect(render(retained, input(["", [], [["width", "2in"]]], "Title"))).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
    await expect(render(retained, source, png.subarray(0, 20))).rejects.toMatchObject({code: "E_RESOURCE"});
    await expect(render(retained, source, png, {limits: {images: 0}})).rejects.toMatchObject({code: "E_LIMIT"});
    await expect(render(retained, source, png, {limits: {outputBytes: 100}})).rejects.toMatchObject({code: "E_LIMIT"});
    const controller = new AbortController();
    await expect(render(retained, source, png, {signal: controller.signal, resources: {async resolve() {controller.abort(); return png;}}})).rejects.toMatchObject({code: "E_CANCELLED"});
  });
}

it("preserves the reported DOCX picture dimensions and bytes through the actual CLI", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", docx);
  const stderr = {write: vi.fn(async () => {})};
  const context: CommandContext = {command: "pandoc", args: ["/input.docx", "-o", "/output.rtf"], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal, stdout: {write: vi.fn(async () => {})}, stderr};
  expect(await createPandocCommand().execute(context)).toEqual({exitCode: 0});
  expect(stderr.write).not.toHaveBeenCalled();
  const output = new TextDecoder().decode(await readFuseFile(fs, "/output.rtf"));
  expect(output).toContain(`\\pngblip\\picw80\\pich40\\picwgoal2880\\pichgoal1440 ${hex(png)}}`);
  expect(hex(await readFuseFile(fs, "/input.docx"))).toBe(hex(docx));
  const resident = await convert([{bytes: docx}], {from: "docx", to: "rtf"}, {});
  expect(resident).toMatchObject({text: output});
  const json = await convert([{bytes: docx}], {from: "docx", to: "json"}, {});
  if (json.kind !== "text") throw new Error("Expected JSON");
  expect(await render(true, {bytes: encode(json.text)})).toBe(output);
});

it("keeps existing CLI output and source bytes unchanged on invalid dimensions", async () => {
  const fs = createMemoryFuseFileSystem(), source = input(["", [], [["width", "50%"]]]).bytes, previous = encode("existing output");
  await writeFuseFile(fs, "/input.json", source); await writeFuseFile(fs, "/picture", png); await writeFuseFile(fs, "/output.rtf", previous);
  const context: CommandContext = {command: "pandoc", args: ["/input.json", "-o", "/output.rtf"], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal, stdout: {write: vi.fn(async () => {})}, stderr: {write: vi.fn(async () => {})}};
  expect(await createPandocCommand().execute(context)).toEqual({exitCode: 2});
  expect(await readFuseFile(fs, "/output.rtf")).toEqual(previous);
  expect(await readFuseFile(fs, "/input.json")).toEqual(source);
  expect(await readFuseFile(fs, "/picture")).toEqual(png);
});
