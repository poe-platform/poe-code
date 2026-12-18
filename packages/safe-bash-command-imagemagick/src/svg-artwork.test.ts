import { readFile } from "node:fs/promises";
import { expect, test, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, createConvertCommand, runMagickCliSync } from "./index.js";

for (const [fixture, reference] of [["shared-symbol.svg", "shared-symbol"], ["shared-symbol-expected.svg", "shared-symbol-expected"], ["shared-symbol-delivered.svg", "shared-symbol-expected"]] as const) {
  test(`magick preserves artwork and source vectors in ${fixture}`, async () => {
    const bytes = new Uint8Array(await readFile(new URL(`./fixtures/svg-artwork/${fixture}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.svg", bytes);
    const args = createCommandArguments(["/input.svg", "/out.png"]);
    let stderr = "";
    const command = createMagickCommand();
    expect(await command.execute({ command: command.name, args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }), stderr).toEqual({ exitCode: 0 });
    expect(stderr).toBe("");
    const image = decodeImage(await readFuseFile(fs, "/out.png"));
    expect([image.width, image.height]).toEqual([360, 180]);
    // Recorded CairoSVG 2.9.1 oracle with DejaVu Sans. Renderers differ at glyph
    // hinting/antialias edges; compare the complete artwork and each counter.
    const oracle = decodeImage(new Uint8Array(await readFile(new URL(`./fixtures/svg-artwork/${reference}.png`, import.meta.url))));
    const error = (x: number, y: number, width: number, height: number) => {
      let sum = 0;
      for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) {
        const offset = (row * image.width + column) * 4;
        for (let channel = 0; channel < 4; channel++) sum += Math.abs(image.data[offset + channel]! - oracle.data[offset + channel]!);
      }
      return sum / (width * height * 4);
    };
    expect(error(0, 0, 360, 180)).toBeLessThan(1.5);
    expect(error(60, 68, 60, 25)).toBeLessThan(6);
    expect(error(230, 68, 60, 25)).toBeLessThan(6);
    expect(await readFuseFile(fs, "/input.svg")).toEqual(bytes);
    const pixel = (x: number, y: number) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
    expect(pixel(0, 0)).toEqual([224, 229, 236, 255]);
    expect(pixel(20, 30)).toEqual([224, 229, 236, 255]);
    expect(pixel(50, 50)[0]).toBeLessThan(120);
    expect(pixel(140, 110)[0]).toBeGreaterThan(pixel(50, 50)[0]!);
    const alias = createConvertCommand();
    expect(await alias.execute({ command: alias.name, args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    })).toEqual({ exitCode: 0 });
    expect(decodeImage(await readFuseFile(fs, "/out.png")).data).toEqual(image.data);
    const files = new Map([["/input.svg", bytes]]);
    expect(runMagickCliSync(["/input.svg", "/out.png"], files)).toMatchObject({ exitCode: 0 });
    expect(decodeImage(files.get("/out.png")!).data).toEqual(image.data);
  });
}

test("convert alias keeps the neighboring flat-color SVG unchanged", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/flat.svg", new TextEncoder().encode('<svg width="4" height="3"><rect width="4" height="3" fill="red"/></svg>'));
  const command = createConvertCommand(), args = createCommandArguments(["/flat.svg", "/out.png"]);
  expect(await command.execute({ command: command.name, args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  })).toEqual({ exitCode: 0 });
  expect([...decodeImage(await readFuseFile(fs, "/out.png")).data]).toEqual(Array.from({ length: 12 }, () => [255, 0, 0, 255]).flat());
});

test("keeps translucent SVG paint bright in PNG output", () => {
  const input = new TextEncoder().encode('<svg width="2" height="1"><defs><linearGradient id="p"><stop stop-color="red"/><stop offset="1" stop-color="red"/></linearGradient></defs><rect width="2" height="1" fill="url(#p)" opacity="0.5"/></svg>');
  const files = new Map([["/input.svg", input]]);
  expect(runMagickCliSync(["/input.svg", "/out.png"], files)).toMatchObject({ exitCode: 0 });
  expect([...decodeImage(files.get("/out.png")!).data.slice(0, 4)]).toEqual([255, 0, 0, 128]);
});
