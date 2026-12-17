import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";

test("registration and plain downloads defer parsers, which are reused for HTML and CSS", async () => {
  const modules = new Map<string, string>();
  const loads = new Map<string, number>();
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (specifier === "parse5" || specifier === "css-tree" || specifier.startsWith("css-tree/")) modules.set(result.url, specifier);
      return result;
    },
    load(url, context, nextLoad) {
      const name = modules.get(url);
      if (name) loads.set(name, (loads.get(name) ?? 0) + 1);
      return nextLoad(url, context);
    }
  });
  const fs = createMemoryFuseFileSystem();
  try {
    const { createWgetCommand } = await import("./index.js");
    const command = createWgetCommand({ authorize: () => true, transport: async ({ url }) => ({
      status: 200, statusText: "OK", headers: [["Content-Type", url.endsWith(".css") ? "text/css" : "text/html"]],
      body: toByteSource(url.endsWith(".css") ? "body { color: red }" : '<link rel="stylesheet" href="main.css"><style>body { color: blue }</style>'),
      dispose: async () => {}
    }) });
    assert.equal(loads.size, 0, "registration must not load HTML or CSS parsers");
    async function run(args: string[]) {
      const values = createCommandArguments([...args, "https://example.test/"]);
      let stderr = "";
      const result = await command.execute({
        command: "wget", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
    }
    await run(["-q"]);
    assert.equal(loads.size, 0, "plain downloads must not load HTML or CSS parsers");
    for (let attempt = 0; attempt < 2; attempt++) {
      await run(["-qpk"]);
      assert.deepEqual(Object.fromEntries([...loads].sort()), {
        "css-tree/generator": 1, "css-tree/parser": 1, "css-tree/walker": 1, parse5: 1
      });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/example.test/main.css")), "body{color:red}");
      assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/example.test/index.html")).includes("body{color:blue}"));
    }
  } finally {
    hooks.deregister();
    await fs.destroy();
  }
});
