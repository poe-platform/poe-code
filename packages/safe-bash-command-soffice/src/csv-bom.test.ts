import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { starCalcCsvEncoder } from "./starcalc-csv.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/csv-bom.json", import.meta.url), "utf8")) as {
  inputs: Record<string, string>;
  cases: { name: string; input: string; args: string[]; exitCode: number; files: Record<string, string> }[];
};

for (const c of fixture.cases) for (const route of ["command", "sdk", "sync"]) {
  if (route === "sync" && !c.name.startsWith("xlsx sheet 0 ")) continue;
  test(`${c.name} (${route}) matches native CSV bytes and preserves its input`, async () => {
    const bytes = new Uint8Array(Buffer.from(fixture.inputs[c.input]!, "base64"));
    const files = new Map<string, Uint8Array>([["/" + c.input, bytes]]);
    if (route !== "command") {
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(c.args, files);
      assert.equal(result.exitCode, c.exitCode, result.stderr);
    } else {
      const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
      let stderr = "";
      try {
        await writeFuseFile(fs, "/" + c.input, bytes);
        const result = await createSofficeCommand().execute({
          command: "soffice", ...createCommandArguments(c.args), fs, cwd: "/", env: {},
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        assert.equal(result.exitCode, c.exitCode, stderr);
        files.clear();
        for (const entry of await readFuseDirectory(fs, "/")) if (entry.type === "file") {
          const path = "/" + new TextDecoder().decode(entry.name);
          files.set(path, await readFuseFile(fs, path));
        }
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
        await fs.destroy();
      }
    }
    assert.deepEqual(files.get("/" + c.input), bytes);
    files.delete("/" + c.input);
    assert.deepEqual(Object.fromEntries([...files].map(([path, contents]) => [path.slice(1), Buffer.from(contents).toString("base64")])), c.files);
  });
}

for (const includeBOM of [false, true]) for (const [charset, hex] of [
  ["76", (includeBOM ? "efbbbf" : "") + "436166c3a90a"],
  ["65535", "fffe430061006600e9000a00"],
  ["1", "436166e90a"],
  ["12", "436166e90a"]
] as const) {
  test(`CSV charset ${charset}, BOM ${includeBOM}, emits its signature once across chunks`, () => {
    const encoder = starCalcCsvEncoder(charset, includeBOM);
    const bytes = Buffer.concat(["", "Caf", "é", "\n", ""].map(chunk => encoder.encode(chunk)));
    assert.equal(bytes.toString("hex"), hex);
  });
}
