import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { svgoCommands } from "../../src/commands/svgo/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled svgo resolves directory plugin paths against the virtual cwd", async t => {
  const fs = createMemoryFuseFileSystem();
  const cwd = "/project/nested";
  await mkdirFusePath(fs, `${cwd}/assets/sub`, { recursive: true });
  for (const name of ["a.svg", "sub/b.svg"])
    await writeFuseFile(fs, `${cwd}/assets/${name}`, new TextEncoder().encode("<svg/>"));
  await writeFuseFile(fs, `${cwd}/svgo.config.mjs`, new TextEncoder().encode(
    'export default {plugins:[{name:"path",fn(root,params,info){root.children[0].attributes["data-path"]=info.path;}}]};'
  ));
  const shell = new Shell({ fs, cwd }).use(svgoCommands());
  t.after(() => shell.dispose());

  const result = await shell.exec("svgo -q -f ./assets -r");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  for (const name of ["a.svg", "sub/b.svg"])
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `${cwd}/assets/${name}`)),
      `<svg data-path="${cwd}/assets/${name}"/>`);

  const explicit = await shell.exec("svgo -q -i ./assets/a.svg");
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, `${cwd}/assets/a.svg`)),
    '<svg data-path="./assets/a.svg"/>');
});
