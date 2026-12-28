import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { StoredXmlDocument } from "safe-bash-xml-engine/stored-document";
import { createXmllintCommand } from "./index.js";

for (const stored of [false, true]) for (const [xml, expression, expected] of [
  ['<r><a>0</a></r>', '/r/a > false()', 'true'],
  ['<r><a>0</a></r>', '/r/a < true()', 'false'],
  ['<r/>', '/r/a <= false()', 'true'],
  ['<r/>', 'false() >= /r/a', 'true'],
  ['<r><a>word</a></r>', 'true() <= /r/a', 'true'],
  ['<r><a>0</a><a>2</a><a>word</a></r>', 'count(/r/a[. > false()])', '3'],
  ['<r><a>0</a><a>2</a><a>word</a></r>', 'count(/r/a[true() <= .])', '3'],
  ['<r><a>0</a></r>', 'count(/r[a < true()])', '0'],
  ['<r/>', 'count(/r[a <= false()])', '1'],
  ['<r/>', '0 > false()', 'false'],
  ['<r/>', '2 > true()', 'true'],
] as const) test(`XPath Boolean comparison (stored=${stored}): ${expression}`, async t => {
  const parse = t.mock.method(StoredXmlDocument, "parse");
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(xml);
  let output = "", errors = "", live = 0;
  const result = await createXmllintCommand().execute({
    command: "xmllint", ...createCommandArguments([
      ...(stored ? ["--nsclean"] : []), "--xpath", expression, "-",
    ]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      const chunk = new Uint8Array(3);
      for (let offset = 0; offset < input.length; offset += chunk.length) {
        const length = Math.min(chunk.length, input.length - offset);
        chunk.set(input.subarray(offset, offset + length));
        yield chunk.subarray(0, length);
        chunk.fill(0xff);
      }
    })(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  });
  assert.equal(result.exitCode, 0, errors);
  assert.equal(output, expected + "\n");
  assert.equal(errors, "");
  assert.equal(parse.mock.callCount(), stored ? 1 : 0);
  assert.equal(live, 0, "all working memory is released");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
