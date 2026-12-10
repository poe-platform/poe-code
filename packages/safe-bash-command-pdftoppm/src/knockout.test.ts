import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosBool, cosName, decodePng, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const source = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-knockout_smask.pdf", import.meta.url)));

it.each(["original", "nonisolated", "no-knockout", "no-mask", "alpha-mask"])("renders knockout shape through commands and sync/async SDKs: %s", async variant => {
  const doc = PdfDocument.load(source);
  const form = doc.cos.getObject(4)!;
  const state = doc.cos.getObject(6)!;
  if (form.kind !== "stream" || state.kind !== "dict") throw new Error("Invalid fixture");
  const group = dictGet(form.dict, "Group")!;
  const mask = dictGet(state, "SMask")!;
  if (group.kind !== "dict" || mask.kind !== "dict") throw new Error("Invalid fixture dictionaries");
  if (variant === "nonisolated") dictSet(group, "I", cosBool(false));
  if (variant === "no-knockout") dictSet(group, "K", cosBool(false));
  if (variant === "no-mask") dictSet(state, "SMask", cosName("None"));
  if (variant === "alpha-mask") dictSet(mask, "S", cosName("Alpha"));
  const input = variant === "original" ? source : doc.save();
  const unchanged = input.slice();
  const argv = ["-png", "-r", "144", "-singlefile", "in.pdf", "out"];
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp");
  await writeFuseFile(fs, "/in.pdf", input);
  const args = createCommandArguments(argv);
  const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
  expect(result.exitCode).toBe(0);
  const output = await readFuseFile(fs, "/out.png");
  const bitmap = decodePng(output);
  const pixel = (x: number) => Array.from(bitmap.data.subarray((160 * bitmap.width + x) * 4, (160 * bitmap.width + x) * 4 + 3));
  expect(pixel(80)).toEqual([255, 0, 0]);
  const blue = variant === "no-mask" || variant === "alpha-mask" ? [0, 0, 255] : [127, 127, 255];
  expect(pixel(280)).toEqual(blue);
  expect(pixel(180)).toEqual(variant === "no-knockout" ? [127, 0, 128] : blue);
  for (const run of [runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync]) {
    const files = new Map([["in.pdf", input]]);
    const sdk = await run(argv, files);
    expect(sdk.exitCode, sdk.stderr).toBe(0);
    expect(files.get("out.png")).toEqual(output);
    expect(files.get("in.pdf")).toEqual(unchanged);
  }
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(unchanged);
});
