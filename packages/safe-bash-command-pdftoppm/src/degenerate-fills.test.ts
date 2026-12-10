import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

it("retains Arbortext's filled underline through CLI and retained rendering", async () => {
  const document = PdfDocument.create();
  const page = document.addPage([612, 792]);
  page.setRawContentStream("q 0.83 0.64 0.02 0 k 206.192 518.06 m 283.238 518.06 l h f* Q");
  const input = document.save();
  const argv = ["-scale-to", "1200", "-singlefile", "-png", "in.pdf", "out"];
  const files = new Map([["in.pdf", input]]);
  expect((await runPdftoppmCli(argv, files)).exitCode).toBe(0);
  const cli = decodePng(files.get("out.png")!);
  const sync = page.renderToBitmap({ dpi: 1200 * 72 / 792 * (1 - Number.EPSILON), thinLineMode: "none" });
  expect([cli.width, cli.height]).toEqual([sync.width, sync.height]);
  expect(cli.data.every((value, index) => value === sync.data[index])).toBe(true);
  const pixel = (415 * cli.width + 360) * 4;
  expect(cli.data[pixel]).toBeLessThan(255);
  expect(cli.data[pixel + 2]).toBeGreaterThan(cli.data[pixel]!);

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp");
  await writeFuseFile(fs, "/in.pdf", input);
  const args = createCommandArguments(argv);
  const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: args.args, argumentValues: args,
    cwd: "/", env: {}, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } });
  expect(result.exitCode).toBe(0);
  const retained = decodePng(await readFuseFile(fs, "/out.png"));
  expect(retained.data.every((value, index) => value === cli.data[index])).toBe(true);
});
