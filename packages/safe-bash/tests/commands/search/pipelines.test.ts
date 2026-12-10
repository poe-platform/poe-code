import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import { createNodeRegexProvider } from "../../../src/node.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/index.js";
import { standardCommands } from "../../../src/commands/index.js";
import { searchCommands } from "../../../src/commands/search/index.js";
import { makeFileSystem } from "./helpers.js";
import { EventEmitter } from "node:events";
import type { RegexWorkerRequest } from "../../../src/commands/regex-execution/provider.js";

const files = {
  "src/first.ts": "export function first() {}\n// TODO: validate\n",
  "src/space name.ts": "// TODO: stream\nexport const next = 1;\n",
  "src/ignored.ts": "// TODO: hidden by ignore\n", "src/.ignore": "ignored.ts\n",
  "src/readme.md": "Documentation\n", "build/cached.ts": "TODO: generated\n", ".ignore": "build/\n",
};

test("agent finds TODO locations and derives sorted source file list", async () => {
  const fs = await makeFileSystem({ args: [], files });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands({ regexExecutor: createNodeRegexProvider() })).use(searchCommands({ regexExecutor: createNodeRegexProvider() }));
  const result = await shell.exec("rg -n -g '*.ts' TODO src | cut -d: -f1 | sort -u | tee changed");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "src/first.ts\nsrc/ignored.ts\nsrc/space name.ts\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/changed")).toString(), result.stdout);
});

test("NUL file lists feed xargs without splitting spaces", async () => {
  const fs = await makeFileSystem({ args: [], files });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands({ regexExecutor: createNodeRegexProvider() })).use(searchCommands({ regexExecutor: createNodeRegexProvider() }));
  const result = await shell.exec("rg -l0 TODO src | xargs -0 cat | rg -n TODO");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2:// TODO: validate\n3:// TODO: stream\n");
});

test("file inventory and missing matches drive shell conditions", async () => {
  const fs = await makeFileSystem({ args: [], files });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands({ regexExecutor: createNodeRegexProvider() })).use(searchCommands({ regexExecutor: createNodeRegexProvider() }));
  const result = await shell.exec("rg --files -g '*.ts' | sort; rg -q FIXME src || printf 'clean\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "src/first.ts\nsrc/ignored.ts\nsrc/space name.ts\nclean\n");
});

test("negative globs preserve repository ignore rules in file inventory pipelines", async () => {
  const fs = await makeFileSystem({ args: [], files });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands({ regexExecutor: createNodeRegexProvider() })).use(searchCommands({ regexExecutor: createNodeRegexProvider() }));
  const result = await shell.exec("rg --files -g '!*.md' | sort");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "src/first.ts\nsrc/space name.ts\n");
});

test("memory-file async regex failure is owned before slow-path fallback", async () => {
  const fs = await makeFileSystem({ args: [], files: { input: "TODO\n" } });
  let requests = 0;
  const provider = { createWorker() {
    const worker = new EventEmitter();
    queueMicrotask(() => worker.emit("message", { ready: true }));
    return Object.assign(worker, {
      postMessage(request: RegexWorkerRequest) {
        const fail = request.descriptor.kind === "rg" && request.rows.length > 0 && ++requests === 1;
        queueMicrotask(() => worker.emit("message", fail
          ? { id: request.id, error: "first batch failed" }
          : { id: request.id, results: request.rows.map(() => Float64Array.of(0, 4)) }));
      },
      async terminate() {},
    });
  } };
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(searchCommands({ regexExecutor: provider }));
  try {
    const result = await shell.exec("rg -l TODO .");
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /first batch failed/u);
    assert.equal(result.stdout, "");
    assert.equal(requests, 1, "a failed asynchronous batch must not be redispatched");
  } finally { await shell.dispose(); }
});

test("file discovery and regex filtering complete when head stops after 35 matches", { timeout: 1000 }, async () => {
  const names = Array.from({ length: 100 }, (_, index) => `tests/mapfile-${String(index).padStart(3, "0")}.ts`);
  const fs = await makeFileSystem({ args: [], files: Object.fromEntries(names.map(name => [name, ""])) });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands({ regexExecutor: createNodeRegexProvider() })).use(searchCommands({ regexExecutor: createNodeRegexProvider() }));
  try {
    const result = await shell.exec('rg --files tests | rg "(mapfile|local.*array|array.*local|function.*scope|scope.*function)" | head -35');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${names.slice(0, 35).join("\n")}\n`);
  } finally { await shell.dispose(); }
});
