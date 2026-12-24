import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));

const argv = process.argv;
const canonical = "node_modules/safe-bash-contracts";
const nested = "node_modules/command/node_modules/safe-bash-contracts";

afterEach(() => {
  process.argv = argv;
  vol.reset();
});

it.each([
  ["safe-bash-command-soffice", false],
  ["safe-bash-command-cp", false],
  ["safe-bash-command-cat", false],
  ["unrelated-package", true]
])("normalizes only supported packages through the CLI: %s", async (directory, retainsNested) => {
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: ["packages/" + directory] }),
    [`packages/${directory}/package.json`]: JSON.stringify({
      name: directory,
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3" }
    }),
    "packages/safe-bash-contracts/package.json": JSON.stringify({ name: "safe-bash-contracts" }),
    [canonical + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" }),
    [canonical + "/dist/command.js"]: "canonical runtime",
    [nested + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }),
    [nested + "/dist/command.js"]: "nested runtime"
  }, process.cwd());
  process.argv = [process.execPath, fileURLToPath(new URL("./isolated-package.mjs", import.meta.url)), "shared-runtime", directory];
  vi.resetModules();

  await import("./isolated-package.mjs");

  expect(fs.existsSync(nested)).toBe(retainsNested);
  expect(fs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("canonical runtime");
});
