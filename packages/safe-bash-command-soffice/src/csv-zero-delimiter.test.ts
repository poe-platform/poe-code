import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createSofficeCommand } from "./command.js";
import { runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice 24.2.7.2: First contains Café, "sales" and numeric 12;
// Second contains Beta and numeric 34. A zero delimiter leaves punctuation raw.
const raw = 'Café, "sales",12\n';
for (const extension of ["ods", "xlsx"]) for (const route of ["command", "async", "sync"]) {
  if (extension === "ods" && route === "sync") continue;
  for (const [quote, sheet, quoteAll, first] of [
    ["0", 0, false, raw],
    ["0", 1, false, raw],
    ["0", 2, false, raw],
    ["0", -1, false, raw],
    ["0", 0, true, raw],
    ["0", -1, true, raw],
    ["34", 0, false, '"Café, ""sales""",12\n'],
    ["39", 0, false, "'Café, \"sales\"',12\n"]
  ] as const) {
    if (route === "sync" && sheet !== 0) continue;
    test(`CSV delimiter ${quote}, sheet ${sheet}, quote-all ${quoteAll} (${extension}, ${route})`, async () => {
      const path = `/book.${extension}`;
      const source = readFileSync(new URL(`./fixtures/csv-zero-delimiter/book.${extension}`, import.meta.url));
      const args = ["--convert-to", `csv:Text - txt - csv (StarCalc):44,${quote},76,1,,0,${quoteAll},true,true,false,false,${sheet},false,false`, path];
      const expected = sheet === 0 ? { "/book.csv": first } : sheet === 1 ? { "/book-First.csv": first }
        : sheet === 2 ? { "/book-Second.csv": "Beta,34\n" } : { "/book-First.csv": first, "/book-Second.csv": "Beta,34\n" };
      const files = new Map<string, Uint8Array>([[path, new Uint8Array(source)]]);
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
        let stderr = "";
        try {
          await writeFuseFile(fs, path, source);
          const result = await createSofficeCommand().execute({ command: "soffice", args, fs, cwd: "/", env: {},
            stdin: { async *[Symbol.asyncIterator]() {} }, signal: AbortSignal.timeout(20_000),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            registerCleanup(fn) { cleanups.push(fn); }
          });
          assert.equal(result.exitCode, 0, stderr);
          for (const entry of await readFuseDirectory(fs, "/")) if (entry.type === "file") {
            const name = "/" + new TextDecoder().decode(entry.name);
            files.set(name, await readFuseFile(fs, name));
          }
        } finally {
          for (const cleanup of cleanups.reverse()) await cleanup();
          await fs.destroy();
        }
      } else {
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      assert.deepEqual(files.get(path), new Uint8Array(source));
      files.delete(path);
      assert.deepEqual(Object.fromEntries([...files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)])), expected);
    });
  }
}
