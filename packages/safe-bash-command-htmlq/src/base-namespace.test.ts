import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createHtmlqCommand, evalSyncHtmlq, htmlqBytes } from "./index.js";

// htmlq 0.5.0 rewrite_relative_url matches a/area/link local names and only
// unqualified href attributes, including elements in foreign namespaces.
const cases = [
  ["SVG anchor", '<svg><a href="x">X</a></svg>', ["a", "-a", "href"], "https://e.test/x\n"],
  ["SVG link and area", '<svg><link href="style"/><area href="map"/></svg>', ["link,area", "-a", "href"], "https://e.test/style\nhttps://e.test/map\n"],
  ["MathML links", '<math><a href="x">X</a><link href="style"/><area href="map"/></math>', ["a,link,area", "-a", "href"], "https://e.test/x\nhttps://e.test/style\nhttps://e.test/map\n"],
  ["HTML links", '<a href="x">X</a><link href="style"><area href="map">', ["a,link,area", "-a", "href"], "https://e.test/x\nhttps://e.test/style\nhttps://e.test/map\n"],
  ["qualified href", '<svg><a xlink:href="x">X</a></svg>', ["a"], '<a xlink:href="x">X</a>\n'],
  ["mixed href namespaces", '<svg><a href="x" xlink:href="keep">X</a></svg>', ["a"], '<a href="https://e.test/x" xlink:href="keep">X</a>\n'],
  ["other local name", '<svg><image href="x"/></svg>', ["image", "-a", "href"], "x\n"],
  ["unselected link", '<svg><a href="x">X</a></svg>', ["svg"], '<svg><a href="x">X</a></svg>\n']
] as const;

for (const mode of ["source", "sync", "command"] as const) {
  for (const [name, input, args, expected] of cases) {
    test(`base URL rewriting: ${mode}, ${name}`, async () => {
      const argv = [...args, "-b", "https://e.test/"];
      const bytes = new TextEncoder().encode(input);
      const signal = new AbortController().signal;
      const decoder = new TextDecoder();
      let output = "";
      if (mode === "sync") {
        assert.equal(evalSyncHtmlq(bytes, argv), expected);
        return;
      }
      const stdin = (async function* () { yield bytes; })();
      if (mode === "source") {
        for await (const chunk of htmlqBytes(stdin, argv, { signal })) output += decoder.decode(chunk);
      } else {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input", bytes);
        const carrier = createCommandArguments([...argv, "-f", "/input"]);
        const context = {
          command: "htmlq", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: {}, signal, stdin, fs,
          stdout: { async write(chunk: Uint8Array) { output += decoder.decode(chunk); } },
          stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
        } as unknown as CommandContext;
        assert.equal((await createHtmlqCommand().execute(context)).exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)), ["input"]);
      }
      assert.equal(output, expected);
    });
  }
}
