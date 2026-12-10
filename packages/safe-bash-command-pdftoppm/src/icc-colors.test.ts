import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

it.each([false, true])("renders embedded Adobe RGB gradient colors (retained=%s)", async retained => {
  const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-transparency_group.pdf", import.meta.url));
  const argv = ["-r", "24", "-png", "-singlefile", "input.pdf", "page"];
  let output: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
    const args = createCommandArguments(argv);
    const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
    expect(result.exitCode).toBe(0); output = await readFuseFile(fs, "/page.png");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } else {
    const files = new Map<string, Uint8Array>([["input.pdf", input]]);
    expect((await runPdftoppmCli(argv, files)).exitCode).toBe(0); output = files.get("page.png")!;
  }
  const image = decodePng(output);
  // Poppler 24.02, -r 24 -png -singlefile, using the embedded Adobe RGB profile.
  for (const [x, y, expected] of [[68, 72, [230, 167, 39]], [150, 116, [192, 23, 82]]] as const) {
    const actual = image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3);
    expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(2));
  }
});
