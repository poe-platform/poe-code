import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "../packages/pdf-ast/src/index.js";

const commandUrl = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftocairoCli } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");

const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/render/fixtures/negative-crop.pdf", import.meta.url)));
// Poppler 24's recorded red-pixel counts: 90, 150, 120, 200.
for (const [x, y, red] of [[-5, -4, 90], [-5, 0, 150], [0, -4, 120], [0, 0, 200], [5, 4, 310], [-25, -24, 0]] as const) {
  for (const [name, cli, command, transparent] of [
    ["Splash", runPdftoppmCli, createPdftoppmCommand, false],
    ["Cairo", runPdftocairoCli, createPdftocairoCommand, false],
    ["Cairo alpha", runPdftocairoCli, createPdftocairoCommand, true],
  ] as const) for (const retained of [false, true]) {
    it(`${name} ${retained ? "retained" : "buffered"} crop ${x},${y} keeps padding and pixels`, async () => {
      const args = ["-png", "-r", "72", "-singlefile", "-x", String(x), "-y", String(y), "-W", "20", "-H", "20", ...(transparent ? ["-transp"] : []), "in.pdf", "out"];
      let png: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args);
        let live = 0;
        const memoryBudget = { reserve(bytes: number) { live += bytes; return () => { live -= bytes; expect(live).toBeGreaterThanOrEqual(0); }; } };
        const result = await command().execute({ command: name.startsWith("Cairo") ? "pdftocairo" : "pdftoppm", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
        expect(result.exitCode).toBe(0); expect(live).toBe(0);
        png = await readFuseFile(fs, "/out.png");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const files = new Map([["in.pdf", input]]);
        expect((await cli(args, files)).exitCode).toBe(0); png = files.get("out.png")!;
        expect(files.get("in.pdf")).toEqual(input);
      }
      const bitmap = decodePng(png); expect([bitmap.width, bitmap.height]).toEqual([20, 20]);
      let reds = 0;
      for (let row = 0; row < 20; row++) for (let col = 0; col < 20; col++) {
        const sx = x + col, sy = y + row, outside = sx < 0 || sy < 0;
        const isRed = !outside && (sx >= 20 || sy >= 10);
        const expected = outside && transparent ? [0, 0, 0, 0] : isRed ? [255, 0, 0, 255] : [255, 255, 255, 255];
        expect(Array.from(bitmap.data.subarray((row * 20 + col) * 4, (row * 20 + col + 1) * 4)), `pixel ${col},${row}`).toEqual(expected);
        if (isRed) reds++;
      }
      expect(reds).toBe(red);
    });
  }
}
