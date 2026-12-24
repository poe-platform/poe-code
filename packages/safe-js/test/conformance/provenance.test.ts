import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fs, vol } from "memfs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sourceProvenance } from "./provenance.js";

vi.mock("node:child_process", () => ({execFileSync: vi.fn()}));
vi.mock("node:fs/promises", async () => {
  const {fs} = await import("memfs");
  return {...fs.promises, default: fs.promises};
});

const root = fileURLToPath(new URL("../../../../", import.meta.url));
beforeEach(() => {
  vi.mocked(execFileSync).mockReturnValue("revision\n");
  vol.fromJSON({
    "package.json": JSON.stringify({workspaces: ["packages/safe-js"]}),
    "package-lock.json": "{}", "tsconfig.json": "{}",
    "packages/safe-js/package.json": "{}", "packages/safe-js/src/run.ts": "export const value=1;",
    "packages/safe-js/dist/run.js": "export const value=1;",
    "packages/safe-js/test/conformance/command.ts": "export {};",
    "packages/unselected/package.json": "{}", "packages/unselected/src/index.ts": "export {};"
  }, root);
});
afterEach(() => {vol.reset();vi.clearAllMocks();});

it("hashes selected runtime sources without traversing excluded package fixtures", async () => {
  fs.symlinkSync("missing", root + "packages/unselected/src/dangling");
  const first = await sourceProvenance();
  expect(Object.keys(first.sourceHashes)).toContain("packages/safe-js/src/run.ts");
  expect(Object.keys(first.sourceHashes).some(path => path.startsWith("packages/unselected/"))).toBe(false);
  fs.writeFileSync(root + "packages/unselected/src/index.ts", "unrelated change");
  expect((await sourceProvenance()).sourceHash).toBe(first.sourceHash);
  fs.writeFileSync(root + "packages/safe-js/src/run.ts", "export const value=2;");
  expect((await sourceProvenance()).sourceHash).not.toBe(first.sourceHash);
});

it("still rejects symbolic links within an admitted runtime", async () => {
  fs.symlinkSync("missing", root + "packages/safe-js/src/dangling");
  await expect(sourceProvenance()).rejects.toThrow("Source provenance rejects symbolic link: packages/safe-js/src/dangling");
});

it.each(["packages/unselected", "packages/*"])("includes SafeJS and the declared workspace pattern %s", async pattern => {
  fs.writeFileSync(root + "package.json", JSON.stringify({workspaces: [pattern]}));
  const first = await sourceProvenance();
  expect(Object.keys(first.sourceHashes)).toEqual(expect.arrayContaining([
    "packages/safe-js/src/run.ts", "packages/unselected/src/index.ts"
  ]));
  fs.writeFileSync(root + "packages/unselected/src/index.ts", "runtime change");
  expect((await sourceProvenance()).sourceHash).not.toBe(first.sourceHash);
});
