import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const manifest = JSON.parse(await readFile(new URL("../../../safe-bash-contracts/package.json", import.meta.url), "utf8"));
for (const route of Object.keys(manifest.exports)) {
  const entry = route === "." ? "index" : route.slice(2);
  test(`public ${entry} contracts retain their owning runtime identity`, async () => {
    const owner = await import(`safe-bash-contracts${route === "." ? "" : "/" + entry}`);
    const publicEntry = await import(`../../src/contracts/${entry}.js`);
    for (const [name, value] of Object.entries(owner)) {
      assert.equal(publicEntry[name], value, `${entry}.${name}`);
    }
  });
}
