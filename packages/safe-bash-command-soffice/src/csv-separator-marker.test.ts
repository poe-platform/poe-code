import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded with LibreOffice 24.2.7.2. The ODS files contain the same cells.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/csv-separator-marker/native.json", import.meta.url), "utf8")) as {
  cases: { name: string; input: string; options: string; output: string }[];
};

for (const extension of ["xlsx", "ods"]) for (const route of ["command", "async", "sync"]) {
  if (extension === "ods" && route === "sync") continue;
  for (const c of fixture.cases) for (const sheet of [0, 1]) {
    if (sheet && (route === "sync" || c.input !== "marker.xlsx")) continue;
    test(`${c.name}, ${extension}, ${route}, sheet ${sheet}`, async () => {
      const name = c.input.replace(".xlsx", "." + extension), path = "/" + name;
      const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/csv-separator-marker/${name}`, import.meta.url)));
      const options = c.options.split(",");
      options[11] = String(sheet);
      // Exercise the same marker through the encoder's optional UTF-8 BOM.
      options[13] = String(sheet === 1);
      const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):" + options.join(","), path];
      const output = path.replace(/\.[^.]+$/, sheet ? `-${extension === "xlsx" ? "marker" : "Sheet1"}.csv` : ".csv");
      const files = new Map<string, Uint8Array>([[path, bytes.slice()]]);
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
        let stderr = "";
        try {
          await writeFuseFile(fs, path, bytes);
          const result = await createSofficeCommand().execute({ command: "soffice", args, fs, cwd: "/", env: {},
            stdin: { async *[Symbol.asyncIterator]() {} }, signal: AbortSignal.timeout(20_000),
            stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
            registerCleanup(cleanup) { cleanups.push(cleanup); }
          });
          assert.equal(result.exitCode, 0, stderr);
          files.set(path, await readFuseFile(fs, path));
          files.set(output, await readFuseFile(fs, output));
        } finally {
          for (const cleanup of cleanups.reverse()) await cleanup();
          await fs.destroy();
        }
      } else {
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      assert.deepEqual(files.get(path), bytes);
      assert.deepEqual(files.get(output), new TextEncoder().encode((sheet ? "\ufeff" : "") + c.output));
    });
  }
}
