import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";

const { files } = await vi.hoisted(async () => {
  const { createFsFromVolume, Volume } = await import("memfs");
  return { files: createFsFromVolume(new Volume()) };
});
vi.mock("node:fs", () => files);

it("prepares native transactions from the installed package despite stale sibling outputs", async () => {
  const root = new URL("../packages/config-mutations-rust/", import.meta.url);
  const manifest = findPackageJSON("@poe-code/config-mutations", new URL("scripts/prepare-host.mjs", root));
  assert.ok(manifest);
  const installed = new URL("dist/", pathToFileURL(manifest));
  const fixtures = new Map([
    [new URL("src/index.d.ts", root), "native declarations"],
    [new URL("../toolcraft-template-rust/src/engine.js", root), "native engine"],
    [new URL("../toolcraft-template-rust/src/data.js", root), "native data"],
    [new URL("../config-mutations/dist/transaction.js", root), "stale workspace runtime"],
    [new URL("../config-mutations/dist/transaction.d.ts", root), "stale workspace declarations"],
    [new URL("transaction.js", installed), "published runtime"],
    [new URL("transaction.d.ts", installed), "published declarations"],
  ]);
  for (const [url, contents] of fixtures) {
    files.mkdirSync(new URL("./", url), { recursive: true });
    files.writeFileSync(url, contents);
  }

  await import("../packages/config-mutations-rust/scripts/prepare-host.mjs");

  for (const [name, contents] of Object.entries({
    "index.d.ts": "native declarations",
    "transaction.js": "published runtime",
    "transaction.d.ts": "published declarations",
    "design/engine.js": "native engine",
    "design/data.js": "native data",
  })) expect(files.readFileSync(fileURLToPath(new URL("dist/" + name, root)), "utf8")).toBe(contents);
});
