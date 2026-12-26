import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRsvgConvertCommand } from "./index.js";

const rect = '<rect x="10" y="10" width="60" height="40" fill="red"';
const cases = [
  [`${rect} opacity="0.5"/>`, "0 0 60 45"],
  [`<g opacity="0.5">${rect}/></g>`, "0 0 60 45"],
  [`${rect} fill-opacity="0.5"/>`, "7 7 53 38"]
];

test.each(["file", "stdin"])("preserves native EPS import bounds through %s", async route => {
  for (const [body, bounds] of cases) {
    const fs = createMemoryFuseFileSystem();
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60">${body}</svg>`;
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
    const args = ["-f", "eps", "-o", "/result.eps", ...(route === "file" ? ["/input.svg"] : [])];
    let stderr = "";
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments(args).args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(route === "stdin" ? source : ""),
      stdout: { async write() { throw new Error("Expected file output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const output = new TextDecoder().decode(await readFuseFile(fs, "/result.eps"));
    expect(output.split("\n").filter(line => line.startsWith("%%BoundingBox:") || line.startsWith("%%PageBoundingBox:")))
      .toEqual([`%%BoundingBox: ${bounds}`, `%%PageBoundingBox: ${bounds}`]);
  }
});
