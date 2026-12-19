import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

test("direct file substitutions drain short reads without probing handle capabilities", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const contents = ["", "\n\n", "one\n", "two\n\n", "é\ninside\n\n", "last"];
  for (const [index, content] of contents.entries()) {
    await writeFuseFile(fs, `/row${index}`, new TextEncoder().encode(content));
  }
  const counts = { open: 0, read: 0, fileInfo: 0, release: 0 };
  const open = fs.open.bind(fs), read = fs.read.bind(fs);
  const fileInfo = fs.fileInfo!.bind(fs), release = fs.release.bind(fs);
  fs.open = async (...args) => { counts.open++; return open(...args); };
  fs.read = async (ino, handle, offset, size, options) => {
    counts.read++;
    return read(ino, handle, offset, Math.min(size, 2), options);
  };
  fs.fileInfo = async (...args) => { counts.fileInfo++; return fileInfo(...args); };
  fs.release = async (...args) => { counts.release++; return release(...args); };

  const result = await shell.exec('for ((i=0;i<6;i++)); do args "$(</row$i)"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
    0, '[""][""]["one"]["two"]["é\\ninside"]["last"]', "",
  ]);
  assert.deepEqual(counts, {
    open: contents.length,
    read: contents.reduce((total, content) => total + Math.ceil(new TextEncoder().encode(content).length / 2) + 1, 0),
    fileInfo: 0,
    release: contents.length,
  });
});

for (const [name, source, stdout] of [
  ["ordinary redirection", "pass </input", "first\nlast\n"],
  ["partial reads", '{ read -r -N 1 first; read -r rest; args "$first" "$rest"; } </input', '["f","irst"]'],
  ["timed reads", '{ read -r -t 1 first; read -r rest; args "$first" "$rest"; } </input', '["first","last"]'],
  ["borrowed descriptor", 'exec 3</input; read -r -u 3 first; rest=$(</dev/fd/3); args "$first" "$rest"; exec 3<&-', '["first","last"]'],
] as const) test(`${name} retains handle capability discovery`, async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new TextEncoder().encode("first\nlast\n"));
  let probes = 0;
  const fileInfo = fs.fileInfo!.bind(fs);
  fs.fileInfo = async (...args) => { probes++; return fileInfo(...args); };
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  assert.equal(probes, 1);
});
