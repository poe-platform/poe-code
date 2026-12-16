import {expect, it, vi} from "vitest";
import {Volume} from "memfs";
import {convert, createStandalonePandocCommand} from "./index.js";

it("publishes shaped PDF text and leaves the destination intact on a glyph limit", async () => {
  const source = "مرحبا بالعالم — שלום עולם — a\u0301 x\u0301";
  const volume = Volume.fromJSON({"/input.md": source});
  const writeFile = vi.fn(async (path: string, bytes: Uint8Array) => {volume.writeFileSync(path, bytes);});
  const stdout = vi.fn(async () => {}), errors: string[] = [];
  const execute = (limits = {}) => createStandalonePandocCommand({limits, yield: async () => {}}).execute({
    args: ["/input.md", "-o", "/output.pdf"], cwd: "/", stdin: [], signal: new AbortController().signal,
    readFile: async path => new Uint8Array(volume.readFileSync(path) as Buffer), writeFile,
    stdout: {write: stdout}, stderr: {write: async bytes => {errors.push(new TextDecoder().decode(bytes));}},
  });
  expect(await execute()).toEqual({exitCode: 0});
  expect(errors).toEqual([]);
  expect(stdout).not.toHaveBeenCalled();
  expect(writeFile).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(volume.readFileSync("/output.pdf") as Buffer);
  expect(await convert([{bytes}], {from: "pdf", to: "plain"}, {yield: async () => {}})).toMatchObject({kind: "text", text: source + "\n"});
  writeFile.mockClear();
  expect(await execute({glyphs: 1})).toEqual({exitCode: 7});
  expect(errors.join("")).toContain("E_LIMIT");
  expect(writeFile).not.toHaveBeenCalled();
  expect(new Uint8Array(volume.readFileSync("/output.pdf") as Buffer)).toEqual(bytes);
  expect(volume.readFileSync("/input.md", "utf8")).toBe(source);
});
