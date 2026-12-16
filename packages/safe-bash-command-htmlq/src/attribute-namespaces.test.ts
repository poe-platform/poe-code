import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createHtmlqCommand, evalSyncHtmlq, htmlqBytes } from "./index.js";

// CSS namespace constraints supported by htmlq 0.5.0 / selectors 0.22.0:
// no prefix and an empty prefix mean no namespace; * accepts any namespace.
const input =
  '<a id="html" HREF="plain">HTML</a>' +
  '<svg xmlns="urn:svg" xmlns:xlink="urn:link" id="svg">' +
  '<a id="linked" xlink:href="target-en words" xml:lang="en-US"/>' +
  '<a id="plain" href="plain"/>' +
  '<a id="both" href="wrong" xlink:href="TARGET-en words"/>' +
  '<a id="reverse" xlink:href="wrong" href="target-en words"/>' +
  '<a id="missing"/></svg><p id="colon" xlink:href="literal"/>';
const cases = [
  ["[*|href]", "html\nlinked\nplain\nboth\nreverse\n"],
  ["[|href]", "html\nplain\nboth\nreverse\n"],
  ["[href]", "html\nplain\nboth\nreverse\n"],
  ["[HREF]", "html\n"],
  ["[*|HREF]", "html\n"],
  ['[*|href="target-en words" i]', "linked\nboth\nreverse\n"],
  ['[*|href="target-en words" s]', "linked\nreverse\n"],
  ['[*|href^="target" i]', "linked\nboth\nreverse\n"],
  ['[*|href$="words"]', "linked\nboth\nreverse\n"],
  ['[*|href*="en"]', "linked\nboth\nreverse\n"],
  ['[*|href~="words"]', "linked\nboth\nreverse\n"],
  ['[*|href|="target" i]', "linked\nboth\nreverse\n"],
  ['[href|="target"]', "reverse\n"],
  ['[|href|="target"]', "reverse\n"],
  ['[*|href="absent"]', ""],
  ["a:not([*|href])", "missing\n"],
  ["[*|lang]", "linked\n"],
  ["[|lang]", ""],
  ["[*|xmlns]", "svg\n"],
  ["[|xmlns]", ""],
  ["[*|xlink]", "svg\n"],
  ["[xlink\\:href]", "colon\n"],
  ["[*|xlink\\:href]", "colon\n"],
  ["[ *|h\\72 ef ]", "html\nlinked\nplain\nboth\nreverse\n"]
] as const;

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} attribute namespaces match local names and any matching value`, async () => {
    for (const [selector, expected] of cases) {
      const args = [selector, "-a", "id"];
      const signal = new AbortController().signal;
      const stdin = (async function* () {
        yield new TextEncoder().encode(input);
      })();
      let output = "";
      if (implementation === "memory") {
        for await (const bytes of htmlqBytes(stdin, args, { signal }))
          output += new TextDecoder().decode(bytes);
      } else {
        const fs = createMemoryFuseFileSystem(),
          carrier = createCommandArguments(args);
        const context = {
          command: "htmlq",
          args: carrier.args,
          argumentValues: carrier,
          cwd: "/",
          env: {},
          fs,
          signal,
          stdin,
          stdout: {
            async write(bytes: Uint8Array) {
              output += new TextDecoder().decode(bytes);
            }
          },
          stderr: {
            async write() {
              assert.fail(`Unexpected diagnostic for ${selector}`);
            }
          }
        } as unknown as CommandContext;
        assert.equal((await createHtmlqCommand().execute(context)).exitCode, 0, selector);
        assert.deepEqual(await readFuseDirectory(fs, "/"), [], "temporary storage is removed");
      }
      assert.equal(output, expected, selector);
    }
  });
}

test("namespace syntax rejects named prefixes, wildcards as attribute names, and split prefixes", async () => {
  for (const selector of ["[xlink|href]", "[*|*]", "[|*]", "[* |href]", "[*| href]", "[| href]"]) {
    const stdin = (async function* () {
      yield new TextEncoder().encode(input);
    })();
    await assert.rejects(
      async () => {
        for await (const ignoredChunk of htmlqBytes(stdin, [selector], {
          signal: new AbortController().signal
        }))
          assert.fail("Invalid selectors must not emit output");
      },
      { code: "E_SELECTOR" },
      selector
    );
  }
});

test("synchronous htmlq supports attribute namespace selection", () => {
  assert.equal(
    evalSyncHtmlq(new TextEncoder().encode(input), ["[*|href]", "-a", "id"]),
    cases[0][1]
  );
});
