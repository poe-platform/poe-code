import { expect, it, vi } from "vitest";
import { fs, vol } from "memfs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));
vi.mock("./finalize-public-package.mjs", () => {
  throw new Error("Release helpers are unavailable in this focused checkout");
});

it("normalizes published runtimes without loading release helpers", async () => {
  const { normalizeSharedRuntimes } = await import("../packages/safe-bash/scripts/pack-dependencies.mjs");
  const canonical = "node_modules/safe-bash-contracts";
  const nested = "node_modules/command/node_modules/safe-bash-contracts";
  vol.fromJSON({
    "package.json": JSON.stringify({ workspaces: ["packages/safe-bash-command-soffice"] }),
    [canonical + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" }),
    [canonical + "/dist/command.js"]: "canonical runtime",
    [nested + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2" }),
    [nested + "/dist/command.js"]: "nested runtime"
  }, process.cwd());
  const packages = new Map([
    ["safe-bash-command-soffice", { directory: "safe-bash-command-soffice", manifest: {
      name: "safe-bash-command-soffice",
      devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3" }
    } }],
    ["safe-bash-contracts", { directory: "safe-bash-contracts", manifest: {
      name: "safe-bash-contracts"
    } }]
  ]);
  try {
    await normalizeSharedRuntimes("safe-bash-command-soffice", packages);
    expect(fs.existsSync(nested)).toBe(false);
    expect(fs.readFileSync(canonical + "/dist/command.js", "utf8")).toBe("canonical runtime");
  } finally {
    vol.reset();
  }
});
