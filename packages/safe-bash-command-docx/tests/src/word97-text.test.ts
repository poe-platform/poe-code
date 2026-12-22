import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createDocxInspectionCommandEngine } from "../../src/sdk.js";

const source = new Uint8Array(readFileSync(new URL("../fixtures/word97/source.doc", import.meta.url)));

it("replaces binary Word text through the command with atomic output and an intact source", async () => {
  const filesystem = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(filesystem, "/source.doc", source);
    let stdout = "", stderr = "";
    const result = await createDocxInspectionCommandEngine().execute({
      args: ["text", "replace", "/source.doc", "--find", "Beta", "--with", "Βήτα — café 🚀", "--first", "-o", "/edited.doc"].map(value => new TextEncoder().encode(value)),
      cwd: "/", signal: new AbortController().signal, filesystem,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stdout).toBe("docx text replace: 1 match replaced\n");
    expect(await readFuseFile(filesystem, "/source.doc")).toEqual(source);
    const output = await readFuseFile(filesystem, "/edited.doc");
    expect(output.subarray(0, 8)).toEqual(source.subarray(0, 8));
    // Native Word97 fixture: first table sector is 4, terminal CLX and annotation boundaries are CPs.
    const table = new DataView(output.buffer, output.byteOffset + 2560);
    expect([9609, 5790, 5794, 5802, 5806].map(at => table.getUint32(at, true))).toEqual([291, 27, 148, 41, 148]);
    expect(new TextDecoder("utf-16le").decode(output)).toContain("Βήτα — café 🚀");
  } finally { await filesystem.destroy(); }
});
