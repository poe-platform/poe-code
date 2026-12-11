import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import {createCommandArguments} from "safe-bash-contracts/command";
import {createMagickCommand} from "./index.js";

it.each(["ppm", "pgm"])("preserves 16-bit PNG precision when writing %s", async format => {
  const raw = Buffer.from(format === "ppm" ? "1234456789abcdef13792468" : "123412341234cdefcdefcdef", "hex");
  const png = readFileSync(new URL(`./fixtures/netpbm-${format}.png`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", png);
  const args = createCommandArguments(["in.png", `out.${format}`]);
  let stderr = "";
  const result = await createMagickCommand().execute({command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  expect(stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const output = Buffer.from(await readFuseFile(fs, `/out.${format}`));
  expect(output).toEqual(Buffer.concat([Buffer.from(`${format === "ppm" ? "P6" : "P5"}\n2 1\n65535\n`), format === "ppm" ? raw : Buffer.from("1234cdef", "hex")]));
});
