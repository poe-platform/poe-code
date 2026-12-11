import { expect, it } from "vitest";
import { publishedExportFiles } from "./published-package-exports.mjs";

it("forwards each condition and wildcard to its published declaration owner", () => {
  const files = publishedExportFiles({ exports: {
    "./safe-bash": { types: { browser: "./dist/types/safe-bash/core.d.ts", default: "./dist/safe-bash.d.ts" }, browser: "./dist/safe-bash/core.js", import: "./dist/safe-bash.js" },
    "./safe-bash/contracts/*": { types: "./dist/types/safe-bash-contracts/*.d.ts", import: "./dist/contracts/*.js" },
  } }, [
    { dir: "safe-bash", name: "@poe-platform/safe-bash", pkg: { exports: { "./core": { types: "./dist/core.d.ts", import: "./dist/core.js" } } } },
    { dir: "safe-bash-contracts", name: "safe-bash-contracts", pkg: { exports: { "./command": { types: "./dist/command.d.ts", import: "./dist/command.js" } } } },
  ]);
  expect(Object.fromEntries(files)).toEqual({
    "dist/types/safe-bash/core.d.ts": 'export * from "@poe-platform/safe-bash/core";\n',
    "dist/safe-bash/core.js": 'export * from "@poe-platform/safe-bash/core";\n',
    "dist/types/safe-bash-contracts/command.d.ts": 'export * from "safe-bash-contracts/command";\n',
    "dist/contracts/command.js": 'export * from "safe-bash-contracts/command";\n',
  });
  expect(files.has("dist/safe-bash.js")).toBe(false);
});

it("retains canonical filesystem forwarding and blocked declarations", () => {
  const files = publishedExportFiles({ exports: {
    "./safe-fs/node": { types: { browser: "./dist/types/safe-fs/node-unavailable.d.ts", default: "./dist/types/safe-fs/node-host.d.ts" }, browser: null, import: "./dist/shared/safe-js/safe-fs-node.js" },
  } }, [{ dir: "safe-fs", name: "@poe-platform/safe-fs", pkg: { exports: {
    "./node": { types: "./dist/node/index.d.ts", import: "./dist/node/index.js" },
  } } }]);
  expect(files.get("dist/types/safe-fs/node-unavailable.d.ts")).toBe("export {};\n");
  expect(files.get("dist/types/safe-fs/node-host.d.ts")).toBe('export * from "@poe-platform/safe-fs/node";\n');
  expect(files.has("dist/shared/safe-js/safe-fs-node.js")).toBe(false);
});

it("refuses missing or conflicting public routes instead of reading sibling dist", () => {
  expect(() => publishedExportFiles({ exports: { "./missing": { types: "./dist/types/owner/private.d.ts", import: "./dist/private.js" } } },
    [{ dir: "owner", name: "published-owner", pkg: { exports: {} } }])).toThrow("Unexported published declaration");
});

it("keeps conditional worker declarations on their explicit public route", () => {
  const files = publishedExportFiles({ exports: {
    "./safe-js/core": { types: { workerd: "./dist/types/safe-js/workerd.d.ts", default: "./dist/types/safe-js/core.d.ts" }, workerd: "./dist/published/safe-js/workerd.js", import: "./dist/shared/safe-js/core.js" },
    "./safe-js/workerd": { types: "./dist/types/safe-js/workerd.d.ts", import: "./dist/published/safe-js/workerd.js" },
  } }, [{ dir: "safe-js", name: "@poe-code/safe-js", pkg: { exports: {
    ".": { types: { workerd: "./dist/workerd.d.ts", browser: "./dist/core.d.ts", default: "./dist/index.d.ts" }, import: "./dist/index.js" },
    "./core": { types: "./dist/core.d.ts", import: "./dist/core.js" },
    "./workerd": { types: { browser: "./dist/node-unavailable.d.ts", default: "./dist/workerd.d.ts" }, import: "./dist/workerd.js" },
  } } }]);
  expect(files.get("dist/shared/safe-js/core.js")).toBe('export * from "@poe-code/safe-js/core";\n');
  expect(files.get("dist/published/safe-js/workerd.js")).toBe('export * from "@poe-code/safe-js/workerd";\n');
});

it("expands wildcard exports using only files shipped by the installed package", () => {
  const files = publishedExportFiles({ exports: {
    "./remote/providers/*": { types: "./dist/types/remote/providers/*.d.ts", import: "./dist/published/remote/providers/*.js" },
  } }, [{ dir: "remote", name: "published-remote", pkg: { exports: {
    "./providers/*": { types: "./dist/providers/*.d.ts", import: "./dist/providers/*.js" },
  } }, files: ["./dist/providers/cloud.d.ts", "./dist/providers/cloud.js", "./dist/private.d.ts"] }]);
  expect(Object.fromEntries(files)).toEqual({
    "dist/types/remote/providers/cloud.d.ts": 'export * from "published-remote/providers/cloud";\n',
    "dist/published/remote/providers/cloud.js": 'export * from "published-remote/providers/cloud";\n',
  });
});

it("preserves default exports from installed image and provider declarations", () => {
  const files = publishedExportFiles({ exports: {
    "./image": { types: "./dist/types/image/index.d.ts", import: "./dist/image.js" },
    "./providers/*": { types: "./dist/types/provider/*.d.ts", import: "./dist/published/provider/*.js" },
  } }, [
    { dir: "image", name: "published-image", pkg: { exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } }, declarations: { "./dist/index.d.ts": 'export { default } from "./sharp.js";' } },
    { dir: "provider", name: "published-provider", pkg: { exports: { "./*": { types: "./dist/*.d.ts", import: "./dist/*.js" } } }, files: ["./dist/rest.d.ts"], declarations: { "./dist/rest.d.ts": 'declare const provider: object; export default provider;' } },
  ]);
  expect(files.get("dist/image.js")).toBe('export * from "published-image";\nexport { default } from "published-image";\n');
  expect(files.get("dist/types/image/index.d.ts")).toBe(files.get("dist/image.js"));
  expect(files.get("dist/published/provider/rest.js")).toBe('export * from "published-provider/rest";\nexport { default } from "published-provider/rest";\n');
});
