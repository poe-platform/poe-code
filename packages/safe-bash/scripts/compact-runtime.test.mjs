import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, mock, test } from "node:test";
import vm from "node:vm";
import { createFsFromVolume, Volume } from "memfs";
import { compactRuntimeJavaScript } from "./compact-runtime.mjs";

afterEach(() => mock.restoreAll());
function fixture(files) {
  const memory = createFsFromVolume(Volume.fromJSON(files));
  for (const method of ["existsSync", "readFileSync", "writeFileSync", "readdirSync"]) mock.method(fs, method, memory[method]);
  return memory;
}

test("removes formatting while preserving comments, directives, names, literals and executable behavior", async () => {
  const source = `#!/usr/bin/env node
// Runtime loader directive
/* Copyright Example; licensed under MIT. */
"use strict";
function describe (value) {
  // A retained bundler hint.
  const suffix = "  spacing inside a string  ";
  return { name: describe.name, value: value + suffix };
}
module.exports = describe(42);
`;
  const memory = fixture({"/pkg/package.json": '{"type":"commonjs"}', "/pkg/dist/index.js": source,
    "/pkg/dist/index.d.ts": "export declare const value: string;\n", "/pkg/dist/LICENSE": "License text\n"});
  await compactRuntimeJavaScript("/pkg");
  const output = memory.readFileSync("/pkg/dist/index.js", "utf8");
  assert.ok(output.length < source.length);
  assert.ok(output.startsWith("#!/usr/bin/env node\n"));
  for (const text of ["Runtime loader directive", "Copyright Example; licensed under MIT.", "A retained bundler hint.", "use strict"])
    assert.ok(output.includes(text));
  const execute = source => {const context = {module: {exports: {}}}; vm.runInNewContext(source, context); return JSON.stringify(context.module.exports);};
  assert.equal(execute(output), execute(source));
  assert.equal(memory.readFileSync("/pkg/dist/index.d.ts", "utf8"), "export declare const value: string;\n");
  assert.equal(memory.readFileSync("/pkg/dist/LICENSE", "utf8"), "License text\n");
});

test("uses each package's module type and honors explicit file extensions", async () => {
  const files = {
    "/pkg/package.json": '{"type":"module"}',
    "/pkg/dist/index.js": 'export const value = await Promise.resolve( 42 );\n',
    "/pkg/dist/legacy.cjs": 'const await = 42; module.exports = await;\n',
    "/pkg/dist/node_modules/legacy/package.json": '{}',
    "/pkg/dist/node_modules/legacy/index.js": 'const await = 42; module.exports = await;\n',
    "/pkg/dist/node_modules/legacy/modern.mjs": 'export const value = await Promise.resolve( 42 );\n',
  };
  const memory = fixture(files);
  await compactRuntimeJavaScript("/pkg");
  for (const [filename,source] of Object.entries(files)) {
    const output = memory.readFileSync(filename, "utf8");
    if (filename.endsWith(".json")) assert.equal(output, source);
    else assert.ok(output.length < source.length, filename);
  }
});
