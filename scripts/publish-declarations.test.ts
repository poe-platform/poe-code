import { expect, it, vi } from "vitest";
import { createFsFromVolume, Volume } from "memfs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { publishDeclarations } from "./publish-declarations.mjs";
vi.mock("../packages/package-lint/dist/source-files.js", () => import("../packages/package-lint/src/source-files.js"));
vi.mock("../packages/package-lint/dist/bundle-policy.js", () => import("../packages/package-lint/src/bundle-policy.js"));

it("publishes installed-package forwarders without requiring sibling build output", async () => {
  const volume = Volume.fromJSON({ "/repo/dist/index.d.ts": 'export * from "@poe-platform/safe-bash";' });
  await publishDeclarations("/repo", {
    exports: { ".": { types: "./dist/index.d.ts" }, "./safe-bash/contracts/*": { types: "./dist/types/safe-bash-contracts/*.d.ts" } },
  }, [], { files: createFsFromVolume(volume).promises,
    forwarders: new Map([["dist/types/safe-bash-contracts/command.d.ts", 'export * from "@poe-platform/safe-bash/contracts/command";\n']]) });
  expect(volume.readFileSync("/repo/dist/types/safe-bash-contracts/command.d.ts", "utf8"))
    .toBe('export * from "@poe-platform/safe-bash/contracts/command";\n');
  expect(volume.existsSync("/repo/packages")).toBe(false);
});

it("binds standalone contract types to the published shell without a contract workspace", async () => {
  const volume = Volume.fromJSON({
    "/repo/packages/command/dist/index.d.ts": 'import type { VirtualShellPlugin } from "safe-bash-contracts"; export declare function plugin(): VirtualShellPlugin; export type Context = import("safe-bash-contracts/command").CommandContext; export type Literal = "safe-bash-contracts"; export * from "safe-bash-contracts-extra";',
  });
  await publishDeclarations("/repo", {
    exports: { "./command": { types: "./dist/types/command/index.d.ts" } },
  }, [{ dir: "command", pkg: { name: "command" } }], { files: createFsFromVolume(volume).promises });
  expect(volume.readFileSync("/repo/dist/types/command/index.d.ts", "utf8")).toBe(
    'import type { VirtualShellPlugin } from "@poe-platform/safe-bash/contracts"; export declare function plugin(): VirtualShellPlugin; export type Context = import("@poe-platform/safe-bash/contracts/command").CommandContext; export type Literal = "safe-bash-contracts"; export * from "safe-bash-contracts-extra";',
  );
});

it("shares the public SafeFS declarations with installed consumers", async () => {
  const volume = Volume.fromJSON({
    "/repo/dist/index.d.ts": 'export type { FuseFileSystem } from "@poe-code/safe-fs/contracts";',
    "/repo/packages/safe-fs/dist/contracts/index.d.ts": 'export interface FuseFileSystem { readonly privateBrand: unique symbol; }',
    "/repo/packages/safe-fs/dist/core.d.ts": 'export * from "./contracts/index.js";',
  });
  await publishDeclarations("/repo", {
    exports: {
      ".": { types: "./dist/index.d.ts" },
      "./safe-fs/core": { types: "./dist/types/safe-fs/core.d.ts" },
    },
    peerDependencies: { "@poe-platform/safe-fs": "^1.0.0" },
  }, [{ dir: "safe-fs", pkg: { name: "@poe-code/safe-fs", exports: {
    "./contracts": { types: "./dist/contracts/index.d.ts" },
  } } }], { files: createFsFromVolume(volume).promises });
  expect(volume.readFileSync("/repo/dist/index.d.ts", "utf8")).toContain('from "@poe-platform/safe-fs/contracts"');
  expect(volume.readFileSync("/repo/dist/types/safe-fs/core.d.ts", "utf8")).toBe('export * from "@poe-platform/safe-fs/core";\n');
  expect(volume.existsSync("/repo/dist/types/safe-fs/contracts/index.d.ts")).toBe(false);
});

it("forwards command contracts to the public owner without copying private brands", async () => {
  const volume = Volume.fromJSON({
    "/repo/dist/index.d.ts": 'export { CommandRegistry } from "safe-bash-contracts/command";',
    "/repo/packages/safe-bash-contracts/dist/command.d.ts": "export declare class CommandRegistry { #private; }",
    "/repo/packages/safe-bash-contracts/dist/private.d.ts": "export declare const internal: unique symbol;",
  });
  await publishDeclarations("/repo", {
    exports: { ".": { types: "./dist/index.d.ts" }, "./safe-bash/contracts/*": { types: "./dist/types/safe-bash-contracts/*.d.ts" } },
  }, [{ dir: "safe-bash-contracts", pkg: { name: "safe-bash-contracts", exports: {
    "./command": { types: "./dist/command.d.ts" },
  } } }], { files: createFsFromVolume(volume).promises });
  expect(volume.readFileSync("/repo/dist/types/safe-bash-contracts/command.d.ts", "utf8"))
    .toBe('export * from "@poe-platform/safe-bash/contracts/command";\n');
  expect(volume.existsSync("/repo/dist/types/safe-bash-contracts/private.d.ts")).toBe(false);
});

it("preserves the native loader's authenticated self-contained declaration", async () => {
  const declaration = readFileSync(new URL("../packages/safe-fs/src/native/loader.d.ts", import.meta.url), "utf8");
  const declarationSha256 = createHash("sha256").update(declaration).digest("hex");
  const volume = Volume.fromJSON({
    "/repo/dist/shared/safe-js/native/fs-seek/loader.d.ts": declaration,
    "/repo/packages/safe-fs/dist/contracts/index.d.ts": "export interface FuseAttributes { size?: bigint; }",
  });
  await publishDeclarations("/repo", {
    imports: { "#safe-fs-native-seek": { types: "./dist/shared/safe-js/native/fs-seek/loader.d.ts" } },
  }, [{ dir: "safe-fs", pkg: { name: "@poe-code/safe-fs", exports: {
    "./contracts": { types: "./dist/contracts/index.d.ts" },
  } } }], { files: createFsFromVolume(volume).promises });
  const published = volume.readFileSync("/repo/dist/shared/safe-js/native/fs-seek/loader.d.ts", "utf8");
  expect(published).toBe(declaration);
  expect(createHash("sha256").update(published).digest("hex")).toBe(declarationSha256);
  expect(volume.existsSync("/repo/dist/types/safe-fs/contracts/index.d.ts")).toBe(false);
});

it("publishes only the reachable declaration closure and survives workspace rebuilds", async () => {
  const original = 'export { Xml } from "xml-owner"; export type Literal = "xml-owner";';
  const volume = Volume.fromJSON({
    "/repo/packages/fs/dist/index.d.ts": original,
    "/repo/packages/xml/dist/index.d.ts": 'export { Xml } from "./model.js";',
    "/repo/packages/xml/dist/model.d.ts": "export declare class Xml {}",
    "/repo/packages/xml/dist/unused.d.ts": 'export * from "missing-private-package";',
    "/repo/dist/types/stale/index.d.ts": "export {};",
    "/repo/dist/cli/internal.d.ts": "export declare function internal(): void;",
    "/repo/dist/agent.compile-check.d.ts": "export type CompileOnly = true;",
    "/repo/dist/cli/internal.js": "export function internal() {}",
  });
  const files = createFsFromVolume(volume).promises;
  const manifest = { exports: { "./fs": { types: "./dist/types/fs/index.d.ts" } } };
  const workspaces = [
    { dir: "fs", pkg: { name: "fs-owner", types: "./dist/index.d.ts" } },
    { dir: "xml", pkg: { name: "xml-owner", exports: { ".": { types: "./dist/index.d.ts" } } } },
  ];
  await publishDeclarations("/repo", manifest, workspaces, { files });
  expect(volume.readFileSync("/repo/packages/fs/dist/index.d.ts", "utf8")).toBe(original);
  expect(volume.readFileSync("/repo/dist/types/fs/index.d.ts", "utf8")).toBe(
    'export { Xml } from "../xml/index.js"; export type Literal = "xml-owner";',
  );
  expect(volume.existsSync("/repo/dist/types/xml/unused.d.ts")).toBe(false);
  expect(volume.existsSync("/repo/dist/types/stale/index.d.ts")).toBe(false);
  expect(volume.existsSync("/repo/dist/cli/internal.d.ts")).toBe(false);
  expect(volume.existsSync("/repo/dist/agent.compile-check.d.ts")).toBe(false);
  expect(volume.readFileSync("/repo/dist/cli/internal.js", "utf8")).toBe("export function internal() {}");
  await files.rm("/repo/packages", { recursive: true });
  expect(volume.readFileSync("/repo/dist/types/xml/model.d.ts", "utf8")).toBe("export declare class Xml {}");
});

it("retains conditional policies, wildcard exports, and shared identity across public roots", async () => {
  const volume = Volume.fromJSON({
    "/repo/dist/index.d.ts": 'export { Value } from "owner";',
    "/repo/packages/owner/dist/index.d.ts": 'export type Value = import("#platform").Value;',
    "/repo/packages/owner/dist/routes/nested/value.d.ts": 'export { Value } from "../../index.js";',
    "/repo/packages/owner/dist/node.d.ts": 'export type Value = import("node:fs").Stats;',
    "/repo/packages/owner/dist/browser.d.ts": "export type Value = Uint8Array;",
  });
  await publishDeclarations("/repo", {
    exports: {
      ".": { types: "./dist/index.d.ts" },
      "./routes/*": { types: "./dist/types/owner/routes/*.d.ts" },
    },
    imports: { "#platform": { types: {
      browser: "./dist/types/owner/browser.d.ts", default: "./dist/types/owner/node.d.ts",
    } } },
  }, [{ dir: "owner", pkg: { name: "owner", types: "./dist/index.d.ts" } }], {
    files: createFsFromVolume(volume).promises,
  });
  expect(volume.readFileSync("/repo/dist/index.d.ts", "utf8")).toContain('from "./types/owner/index.js"');
  expect(volume.readFileSync("/repo/dist/types/owner/index.d.ts", "utf8")).toContain('import("#platform")');
  expect(volume.readFileSync("/repo/dist/types/owner/routes/nested/value.d.ts", "utf8")).toContain('from "../../index.js"');
  expect(volume.existsSync("/repo/dist/types/owner/node.d.ts")).toBe(true);
  expect(volume.existsSync("/repo/dist/types/owner/browser.d.ts")).toBe(true);
});

it("fails missing reachable declarations before replacing an existing publication", async () => {
  const volume = Volume.fromJSON({
    "/repo/packages/owner/dist/index.d.ts": 'export { Value } from "./missing.js";',
    "/repo/dist/types/owner/index.d.ts": "previous publication",
  });
  await expect(publishDeclarations("/repo", {
    exports: { ".": { types: "./dist/types/owner/index.d.ts" } },
  }, [{ dir: "owner", pkg: { name: "owner" } }], {
    files: createFsFromVolume(volume).promises,
  })).rejects.toThrow("missing");
  expect(volume.readFileSync("/repo/dist/types/owner/index.d.ts", "utf8")).toBe("previous publication");
});

it("relocates inferred workspace dist imports into the public declaration closure", async () => {
  const volume = Volume.fromJSON({
    "/repo/packages/owner/dist/index.d.ts": 'export type Value = import("packages/config/dist/types.js").Value;',
    "/repo/packages/config/dist/types.d.ts": "export interface Value { enabled: boolean; }",
  });
  await publishDeclarations("/repo", {
    exports: { ".": { types: "./dist/types/owner/index.d.ts" } },
  }, [
    { dir: "owner", pkg: { name: "owner" } },
    { dir: "config", pkg: { name: "config" } },
  ], { files: createFsFromVolume(volume).promises });
  expect(volume.readFileSync("/repo/dist/types/owner/index.d.ts", "utf8")).toBe(
    'export type Value = import("../config/types.js").Value;',
  );
  expect(volume.readFileSync("/repo/dist/types/config/types.d.ts", "utf8")).toBe("export interface Value { enabled: boolean; }");
});

it("refuses explicitly blocked workspace exports instead of guessing a dist path", async () => {
  const volume = Volume.fromJSON({
    "/repo/dist/index.d.ts": 'export type Value = import("owner/blocked").Value;',
    "/repo/packages/owner/dist/blocked.d.ts": "export type Value = string;",
  });
  await expect(publishDeclarations("/repo", {
    exports: { ".": { types: "./dist/index.d.ts" } },
  }, [{ dir: "owner", pkg: { name: "owner", exports: { "./blocked": { types: null } } } }], {
    files: createFsFromVolume(volume).promises,
  })).rejects.toThrow("Missing or blocked workspace declaration export: owner/blocked");
});

it("preserves ESM and CommonJS declaration extensions for vendor type imports", async () => {
  const volume = Volume.fromJSON({
    "/repo/dist/index.d.ts": 'export type Font = import("../packages/safe-bash-pdf-engine/dist/vendor/font.mjs").Font; export type Image = import("../packages/safe-bash-pdf-engine/dist/vendor/image.cjs").Image;',
    "/repo/packages/safe-bash-pdf-engine/dist/vendor/font.d.mts": "export interface Font {}",
    "/repo/packages/safe-bash-pdf-engine/dist/vendor/image.d.cts": "export interface Image {}",
  });
  await publishDeclarations("/repo", { exports: { ".": { types: "./dist/index.d.ts" } } }, [], {
    files: createFsFromVolume(volume).promises,
  });
  expect(volume.readFileSync("/repo/dist/index.d.ts", "utf8")).toContain('import("./types/safe-bash-pdf-engine/vendor/font.mjs")');
  expect(volume.readFileSync("/repo/dist/index.d.ts", "utf8")).toContain('import("./types/safe-bash-pdf-engine/vendor/image.cjs")');
  expect(volume.existsSync("/repo/dist/types/safe-bash-pdf-engine/vendor/font.d.mts")).toBe(true);
  expect(volume.existsSync("/repo/dist/types/safe-bash-pdf-engine/vendor/image.d.cts")).toBe(true);
});

it.each(["symlink", "held-identity"])("rejects %s source declarations before copying their bytes", async defect => {
  const volume = Volume.fromJSON({
    "/repo/packages/owner/src/held.d.ts": "excluded bytes",
    "/repo/packages/owner/dist/placeholder": "",
    "/repo/dist/types/owner/index.d.ts": "previous publication",
  });
  if (defect === "symlink") volume.symlinkSync("../src/held.d.ts", "/repo/packages/owner/dist/index.d.ts");
  else volume.linkSync("/repo/packages/owner/src/held.d.ts", "/repo/packages/owner/dist/index.d.ts");
  const files = createFsFromVolume(volume).promises;
  const read = vi.spyOn(files, "readFile");
  await expect(publishDeclarations("/repo", { exports: { ".": { types: "./dist/types/owner/index.d.ts" } } }, [
    { dir: "owner", pkg: { name: "owner", poeCode: { packageLint: { sourceExclude: ["src/held.d.ts"] } } } },
  ], { files })).rejects.toThrow();
  expect(read).not.toHaveBeenCalledWith("/repo/packages/owner/dist/index.d.ts", "utf8");
  expect(volume.readFileSync("/repo/dist/types/owner/index.d.ts", "utf8")).toBe("previous publication");
});
