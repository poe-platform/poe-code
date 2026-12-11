import { describe, expect, it } from "vitest";
import { publicPackageExports } from "./package-public.mjs";

describe("public npm companion exports", () => {
  it("keeps existing routes and exposes installed companion APIs with their conditions", () => {
    const source = { exports: { "./pdf-ast": { import: "./dist/pdf-ast.js" } } };
    const companion = { name: "@poe-platform/ssconvert", exports: {
      "./commands": { types: "./dist/commands.d.ts", workerd: null, browser: null, import: "./dist/commands.js" }
    }, poeCode: { safeLibraryExports: { "safe-bash": { "./ssconvert/commands": "./commands" } } } };
    const result = publicPackageExports("safe-bash", source, new Map([["ssconvert", companion]]));
    expect(result.exports["./pdf-ast"]).toEqual(source.exports["./pdf-ast"]);
    expect(result.exports["./ssconvert/commands"]).toEqual({
      types: "./dist/public/ssconvert/commands.d.ts", workerd: null, browser: null,
      import: "./dist/public/ssconvert/commands.js"
    });
    expect(result.files.get("./dist/public/ssconvert/commands.js")).toBe('export * from "ssconvert/commands";\n');
    expect(result.files.get("./dist/public/ssconvert/commands.d.ts")).toBe('export * from "ssconvert/commands";\n');
    expect(Object.keys(source.exports)).toEqual(["./pdf-ast"]);
  });

  it("retains the public SafeJS filesystem aliases using the external filesystem", () => {
    const result = publicPackageExports("safe-js", { exports: {} }, new Map());
    for (const suffix of ["", "/core", "/node"]) {
      const entry = result.exports["./fs" + suffix];
      expect(result.files.get(entry.import)).toBe(`export * from "@poe-platform/safe-fs${suffix}";\n`);
    }
    expect(result.exports["./fs/node"].browser).toBeNull();
  });

  it("rejects a companion route absent from its installed version", () => {
    expect(() => publicPackageExports("safe-bash", { exports: {} }, new Map([["companion", {
      exports: {}, poeCode: { safeLibraryExports: { "safe-bash": { "./companion": "./missing" } } }
    }]]))).toThrow("Missing published companion export");
  });
});

it("retains the established SafeFS browser and Worker export routes", () => {
  const source={exports:{
    ".":{types:{default:"./dist/index.d.ts"},import:"./dist/index.js"},
    "./contracts":{types:"./dist/contracts/index.d.ts",import:"./dist/contracts/index.js"},
    "./node":{types:"./dist/node/index.d.ts",import:"./dist/node/index.js"},
    "./fs/real":{types:"./dist/fs/real/index.d.ts",workerd:null,browser:null,import:"./dist/fs/real/index.js"}
  }};
  const result=publicPackageExports("safe-fs",source,new Map()).exports;
  expect(result["./contracts"].browser).toBe("./dist/core.js");
  expect(result["./contracts"].types.default).toBe("./dist/contracts/index.d.ts");
  expect(result["./contracts"].types.browser).toBe("./dist/contracts/index.d.ts");
  expect(result["./contracts"].types.workerd).toBe("./dist/contracts/index.d.ts");
  expect(result["."].types.browser).toBe("./dist/core.d.ts");
  expect(result["./fs/real"].workerd).toBe("./dist/fs/real/index.js");
  expect(result["./fs/real"].types.browser).toBe("./dist/node-unavailable.d.ts");
  expect(result["./node"].import).toBe("./dist/node-host.js");
});
