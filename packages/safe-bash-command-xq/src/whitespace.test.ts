import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

// Recorded Python xq 3.4.3 with xmltodict 0.13.0 and 1.1.1; both agree.
const cases = [
  ["<root>\ufeffvalue\ufeff</root>", '{"root":"\ufeffvalue\ufeff"}\n', "<root>\ufeffvalue\ufeff</root>\n"],
  ["<root>\u0085value\u0085</root>", '{"root":"value"}\n', "<root>value</root>\n"],
  ['<root a="x">\ufeff<item/>\ufeff</root>', '{"root":{"@a":"x","item":null,"#text":"\ufeff\ufeff"}}\n', '<root a="x">\n  <item></item>\n\ufeff\ufeff</root>\n'],
  ['<root a="x">\u0085<item/>\u0085</root>', '{"root":{"@a":"x","item":null}}\n', '<root a="x">\n  <item></item>\n</root>\n'],
  ["<root>\ufeff</root>", '{"root":"\ufeff"}\n', "<root>\ufeff</root>\n"],
  ["<root>\u0085</root>", '{"root":null}\n', "<root></root>\n"],
  ["<root> value \n </root>", '{"root":"value"}\n', "<root>value</root>\n"],
  ["<root>\u00a0value\u00a0</root>", '{"root":"value"}\n', "<root>value</root>\n"],
  ["<root>\u2003value\u2003</root>", '{"root":"value"}\n', "<root>value</root>\n"],
  ["<root>\u200bvalue\u200b</root>", '{"root":"\u200bvalue\u200b"}\n', "<root>\u200bvalue\u200b</root>\n"],
  ["<root>α\ufeffβ\u0085γ</root>", '{"root":"α\ufeffβ\u0085γ"}\n', "<root>α\ufeffβ\u0085γ</root>\n"],
  ['<root a="\ufeffvalue\u0085">🙂</root>', '{"root":{"@a":"\ufeffvalue\u0085","#text":"🙂"}}\n', '<root a="\ufeffvalue\u0085">🙂</root>\n'],
] as const;

for (const [index, [input, json, xml]] of cases.entries()) for (const flag of ["-c", "-x"]) {
  for (const width of [1, 7, 65536]) test(`xq ${flag} Python text whitespace, case ${index}, read width ${width}`, async () => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    let live = 0;
    const bytes = new TextEncoder().encode(input);
    try {
      await writeFuseFile(fs, "/doc.xml", bytes);
      const result = await createXqCommand().execute({
        command: "xq", ...createCommandArguments([flag, ".", "doc.xml"]), cwd: "/", env: {},
        fs: { ...fs, async read(path, handle, offset, length) { return fs.read(path, handle, offset, Math.min(length, width)); } },
        signal: new AbortController().signal, stdin: (async function* () {})(),
        memoryBudget: { reserve(amount) { live += amount; return () => { live -= amount; }; } },
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
        stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), flag === "-c" ? json : xml);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/doc.xml"), bytes);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["doc.xml"]);
    } finally { await fs.destroy(); }
  });
}
