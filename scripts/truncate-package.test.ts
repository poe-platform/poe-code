import {readFile} from "node:fs/promises";
import {createFsFromVolume, Volume} from "memfs";
import {collectPackageFiles, findBundleIssues} from "../packages/package-lint/src/bundle-policy.js";
import {expect, it} from "vitest";


it("ships the truncate runtime import in the command package", async () => {
  const manifest = JSON.parse(await readFile(new URL("../packages/safe-bash-command-truncate/package.json", import.meta.url), "utf8"));
  const assets = ["module.js", "module.workerd.js"].map(name => "dist/" + name);
  const files = createFsFromVolume(Volume.fromJSON(Object.fromEntries(assets.map(name => ["/repo/" + name, "payload"])))).promises;
  const packed = await collectPackageFiles("/repo", manifest.files, {
    readdir: filename => files.readdir(filename, {withFileTypes: true}),
    stat: filename => files.stat(filename)
  });
  expect(findBundleIssues({imports: manifest.imports}, new Set(), {
    outputs: {"dist/safe-bash.js": {imports: [{path: "#truncate-wasm", external: true}]}}
  }, packed)).toEqual([]);
  for (const asset of assets) expect(packed.has(asset), asset).toBe(true);
});
