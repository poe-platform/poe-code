import {readFile} from "node:fs/promises";
import {createFsFromVolume, Volume} from "memfs";
import {expect, it} from "vitest";
import {collectPackageFiles, findBundleIssues} from "../packages/package-lint/src/bundle-policy.js";

it("ships both FFmpeg morphology loaders and their Wasm payloads", async () => {
  const manifest = JSON.parse(await readFile(new URL("../packages/safe-bash-command-ffmpeg/package.json", import.meta.url), "utf8"));
  const directory = "dist/";
  const assets = ["morphology-module.js", "morphology-module.workerd.js", "morphology-data.js", "morphology.wasm"].map(name => directory + name);
  const volume = Volume.fromJSON(Object.fromEntries(assets.map(name => ["/repo/" + name, "payload"])));
  const files = createFsFromVolume(volume).promises;
  const packed = await collectPackageFiles("/repo", manifest.files, {
    readdir: filename => files.readdir(filename, {withFileTypes: true}),
    stat: filename => files.stat(filename)
  });
  expect(findBundleIssues({imports: manifest.imports}, new Set(), {
    outputs: {"dist/index.js": {imports: [{path: "#ffmpeg-morphology-wasm", external: true}]}}
  }, packed)).toEqual([]);
  for (const asset of assets) expect(packed.has(asset), asset).toBe(true);
});
