import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createIdentifyCommand } from "./index.js";

it.each([
  ["ppm", "Undefined"],
  ["png", "Zip"],
  ["jpeg", "JPEG"],
  ["bmp", "None"]
])("identifies %s compression through both property spellings", async (format, compression) => {
  const ppm = Buffer.concat([
    Buffer.from("P6\n3 2\n255\n"),
    Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  ]);
  const bytes = format === "ppm" ? ppm : readFileSync(new URL(`./fixtures/compression.${format}`, import.meta.url));

  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, `/tile.${format}`, bytes);
  let stdout = "", stderr = "";
  const result = await createIdentifyCommand().execute({
    command: "identify",
    args: createCommandArguments(["-format", "%C|%[compression]", `tile.${format}`]).args,
    cwd: "/", env: {}, fs:fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result).toEqual({ exitCode: 0 });
  expect(stderr).toBe("");
  expect(stdout).toBe(`${compression}|${compression}`);
});
