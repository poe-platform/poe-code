import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

const gif = Buffer.from("R0lGODlhAgABAPAAAAD/AAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgABAAACAgQKACH5BAAAAAAALAAAAAABAAEAgP8AAAAAAAICRAEAOw==", "base64");

  it.each([
    { selector: "2,1", later: true, list: false, stdout: "1;0;", error: "invalid image index 2" },
    { selector: "1,2", later: true, list: false, stdout: "1;0;", error: "invalid image index 2" },
    ...[false, true].flatMap(later => [false, true].map(list => ({
      selector: "1 3", later, list, stdout: later ? "1;" : "", error: "invalid image index '1 3'"
    })))
  ])(`sync: handles invalid selector $selector (later=$later, list=$list)`, async ({ selector, later, list, stdout: expectedOutput, error }) => {
    const files = new Map([["/clip.gif", gif], ["/a.ppm", Buffer.from("P3\n1 1\n255\n255 0 0\n")]]);
    const inputs = [`/clip.gif[${selector}]`, ...(later ? [selector === "1 3" ? "/clip.gif[1]" : "/a.ppm"] : [])];
    if (list) files.set("/inputs.txt", Buffer.from(inputs.map(input => `"${input}"`).join("\n")));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["-format", "%s;", ...(list ? ["@/inputs.txt"] : inputs)];

    const result = runIdentifyCliSync(args, files);
    expect(result.stdout).toBe(expectedOutput);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
    expect(files.get("/clip.gif")).toEqual(gif);
    expect(await readFuseFile(fs, "/clip.gif")).toEqual(new Uint8Array(gif));
  });
