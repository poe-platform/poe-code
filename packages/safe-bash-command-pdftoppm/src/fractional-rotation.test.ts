import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, createPdftoppmCommand, runPdftocairoCli, runPdftoppmCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/rotated-quadrants.pdf", import.meta.url)));
const sentinel = new TextEncoder().encode("unrelated destination");

for (const [name, create, run, flags, extension] of [
  ["pdftoppm", createPdftoppmCommand, runPdftoppmCli, [], "ppm"],
  ["pdftocairo", createPdftocairoCommand, runPdftocairoCli, ["-png"], "png"],
] as const) for (const retained of [false, true]) for (const target of [40, 48]) {
  test(`${name} preserves the fractional rotated origin (${retained ? "retained" : "buffered"}, scale-to ${target})`, async () => {
    const args = [...flags, "-scale-to", String(target), "-f", "2", "-l", "2", "/a.pdf", "/page"];
    const output = `/page-2.${extension}`;
    let bytes: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/a.pdf", input);
      await writeFuseFile(fs, "/page-1.ppm", sentinel);
      await writeFuseFile(fs, "/scratch/unrelated", sentinel);
      const before = await readFuseDirectory(fs, "/scratch");
      const argumentValues = createCommandArguments(args);
      let live = 0, peak = 0;
      const result = await create().execute({
        command: name, args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write() { assert.fail("Unexpected stderr"); } },
        memoryBudget: { reserve(size) {
          live += size; peak = Math.max(peak, live);
          return () => { live -= size; assert.ok(live >= 0); };
        } },
      });
      assert.equal(result.exitCode, 0);
      assert.ok(peak > 0);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), before);
      assert.deepEqual(await readFuseFile(fs, "/scratch/unrelated"), sentinel);
      assert.deepEqual(await readFuseFile(fs, "/page-1.ppm"), sentinel);
      assert.deepEqual(await readFuseFile(fs, "/a.pdf"), input);
      bytes = await readFuseFile(fs, output);
    } else {
      const files = new Map([["/a.pdf", input], ["/page-1.ppm", sentinel]]);
      assert.deepEqual(await run(args, files), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(files.get("/a.pdf"), input);
      assert.deepEqual(files.get("/page-1.ppm"), sentinel);
      bytes = files.get(output)!;
    }
    // Independent Poppler 26.12 captures: scale-to 40 gives 27x40 and a solid
    // red/green left column. The 48 control has integral scale 2 and gives 32x48.
    const width = target === 40 ? 27 : 32, height = target;
    let pixel: (x: number, y: number) => number[];
    if (extension === "png") {
      const image = decodePng(bytes);
      assert.deepEqual([image.width, image.height], [width, height]);
      pixel = (x, y) => [...image.data.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];
    } else {
      const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
      assert.deepEqual(bytes.subarray(0, header.length), header);
      assert.equal(bytes.length, header.length + width * height * 3);
      pixel = (x, y) => [...bytes.subarray(header.length + (y * width + x) * 3, header.length + (y * width + x + 1) * 3), 255];
    }
    for (let y = 0; y < height; y++) {
      assert.deepEqual(pixel(0, y), y < height / 2 ? [255, 0, 0, 255] : [0, 255, 0, 255], `left edge at y=${y}`);
    }
    for (const [x, y, expected] of [
      [5, height / 4, [255, 0, 0, 255]], [20, height / 4, [0, 0, 255, 255]],
      [5, height * 3 / 4, [0, 255, 0, 255]], [20, height * 3 / 4, [0, 0, 0, 255]],
    ] as const) assert.deepEqual(pixel(x, y), expected);
  });
}
