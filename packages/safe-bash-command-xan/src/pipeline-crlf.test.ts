import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createXanCommand } from "./index.js";

for (const file of [false, true]) {
  for (const [name, script, stdout] of [
    ["CRLF continuation", "select value |\\\r\ncount", "2\n"],
    ["CRLF separator", "select value |\r\ncount", "2\n"],
    ["LF continuation", "select value |\\\ncount", "2\n"],
    ["LF separator", "select value |\ncount", "2\n"],
    ["continued word", "sel\\\r\nect value | count", "2\n"],
    ["double-quoted continuation", 'select "val\\\r\nue" | count', "2\n"],
    ["quoted selectors", 'select \'value\' | select "value"', "value\na\nb\n"],
    ["single-quoted CRLF", "select -e '\"a\r\nb\" as result' | slice -l 1", 'result\n"a\nb"\n'],
    ["bare CR", "select -e '\"a\rb\" as result' | slice -l 1", 'result\n"a\rb"\n'],
    ["CRLF comment", "# select missing\r\nselect value |\\\r\ncount", "2\n"],
  ] as const) {
    test(`run ${file ? "file" : "inline"} handles ${name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = new TextEncoder().encode("value\na\nb\n");
      const scriptBytes = new TextEncoder().encode(script);
      const out: Uint8Array[] = [], err: Uint8Array[] = [];
      let live = 0;
      try {
        await writeFuseFile(fs, "/data.csv", input);
        if (file) await writeFuseFile(fs, "/script.xan", scriptBytes);
        const result = await createXanCommand().execute({
          command: "xan", args: ["run", ...(file ? ["-f", "script.xan"] : [script]), "data.csv"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
          stdout: { async write(bytes) { out.push(bytes.slice()); } },
          stderr: { async write(bytes) { err.push(bytes.slice()); } },
        });
        assert.equal(live, 0);
        assert.deepEqual(
          { ...result, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() },
          { exitCode: 0, stdout, stderr: "" },
        );
        assert.deepEqual(await readFuseFile(fs, "/data.csv"), input);
        if (file) assert.deepEqual(await readFuseFile(fs, "/script.xan"), scriptBytes);
      } finally { await fs.destroy(); }
    });
  }
}
