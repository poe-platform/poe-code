import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { byteChunks, convert } from "./fixtures.js";

test("ordinary tables avoid repeated retained rendering intermediates", async t => {
  let reads = 0, writes = 0, allocations = 0, allocatedBytes = 0;
  const { read, write, allocate } = PagedStorage.prototype;
  t.mock.method(PagedStorage.prototype, "read", function (this: PagedStorage, ...args: Parameters<typeof read>) {
    reads++; return read.apply(this, args);
  });
  t.mock.method(PagedStorage.prototype, "write", function (this: PagedStorage, ...args: Parameters<typeof write>) {
    writes++; return write.apply(this, args);
  });
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    allocations++; allocatedBytes += length; return allocate.call(this, length);
  });
  let input = "<table><tr><th>ID</th><th>Name</th><th>Status</th></tr>";
  let expected = "| ID | Name | Status |\n| --- | --- | --- |\n";
  for (let index = 0; index < 32; index++) {
    input += `<tr><td>${index}</td><td>café</td><td>OK</td></tr>`;
    expected += `| ${index} | café | OK |\n`;
  }
  const result = await convert(input + "</table>");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  // Deliberate headroom; these are operation bounds, not timing assertions.
  assert.ok(reads < 7500, `${reads} reads`);
  assert.ok(writes < 4000, `${writes} writes`);
  assert.ok(allocations < 2500, `${allocations} allocations`);
  assert.ok(allocatedBytes < 180000, `${allocatedBytes} allocated bytes`);
});

for (const route of ["stdin", "file", "chunks"] as const) test(`mixed table cells preserve output and release spilled storage through ${route}`, async t => {
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 1);
    return allocate.call(this, length);
  });
  const fs = createMemoryFuseFileSystem();
  const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
  let opened = 0, closed = 0;
  const handles = new Set<Awaited<ReturnType<typeof create>>["fh"]>();
  fs.createAnonymous = async (...args) => {
    const file = await create(...args);
    opened++; handles.add(file.fh);
    return file;
  };
  fs.release = async (...args) => {
    if (handles.delete(args[1])) closed++;
    return release(...args);
  };
  const input = '<table><tr><th align="left">Text</th><th>Code</th><th>Empty</th><th>End</th></tr>' +
    '<tr><td> café 😀 | \\ </td><td><code> a  b </code></td><td></td><td><b>bold</b> tail</td></tr>'.repeat(16) +
    '<tr><td>padded</td></tr></table>';
  const expected = '| Text | Code | Empty | End |\n| :--- | --- | --- | --- |\n' +
    '| café 😀 \\| \\\\ | `  a  b  ` |  | **bold** tail |\n'.repeat(16) +
    '| padded |  |  |  |\n';
  try {
    if (route === "file") await writeFuseFile(fs, "/input.html", new TextEncoder().encode(input));
    const result = await convert(route === "file" ? "" : route === "chunks" ? byteChunks(input, 7) : input, {}, {
      fs, args: route === "file" ? ["input.html"] : [],
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.ok(opened > 0);
    assert.equal(closed, opened);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), route === "file" ? ["input.html"] : []);
  } finally { await fs.destroy(); }
});
