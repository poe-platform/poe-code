import fs from "node:fs";
import path from "node:path";
import { minVersion, satisfies } from "semver";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

type PackageJson = {
  bin?: Record<string, string>;
  bundledDependencies?: string[];
  bundleDependencies?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: Record<string, string>;
  exports?: Record<string, unknown>;
  files?: string[];
  name?: string;
  optionalDependencies?: Record<string, string>;
  private?: boolean;
  publishConfig?: {
    access?: string;
  };
  repository?: {
    directory?: string;
  };
};

function readPackageJson(relativePath: string): PackageJson {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), "utf8")) as PackageJson;
}

function getUnbundledWorkspaceDeps(pkg: PackageJson): string[] {
  const bundled = new Set([...(pkg.bundledDependencies ?? []), ...(pkg.bundleDependencies ?? [])]);
  return Object.keys(pkg.dependencies ?? {}).filter(
    (name) => name.startsWith("@poe-code/") && !bundled.has(name)
  );
}

describe("standalone package publish metadata", () => {
  it("keeps SafeJS outside the Poe Code runtime", () => {
    const root = readPackageJson("package.json");
    expect(root.dependencies).not.toHaveProperty("@poe-code/safe-js");
    expect(root.bundleDependencies).not.toContain("@poe-code/safe-js");
  });

  it.each(["package.json", "packages/poe-agent/package.json"])(
    "%s requires a patched shell-quote consumer floor",
    (relativePath) => {
      const range = readPackageJson(relativePath).dependencies?.["shell-quote"];
      expect(range).toBeDefined();
      expect(satisfies(minVersion(range!)!, ">=1.9.0 <2")).toBe(true);
    }
  );

  it("keeps the plan maintenance parser in development dependencies", () => {
    const pkg = readPackageJson("package.json");
    expect(pkg.dependencies).not.toHaveProperty("gray-matter");
    expect(pkg.devDependencies?.["gray-matter"]).toBeDefined();
    expect(pkg.bundleDependencies).not.toContain("gray-matter");
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
    const yaml = lock.packages["node_modules/gray-matter/node_modules/js-yaml"];
    expect(satisfies(yaml.version, ">=3.15.1 <4")).toBe(true);
    expect(yaml.inBundle).not.toBe(true);
  });

  it("does not install workspace packages already included in the root bundle", () => {
    const dependencies = readPackageJson("package.json").dependencies;
    expect(dependencies).not.toHaveProperty("toolcraft");
    expect(dependencies?.["tiny-stdio-mcp-server"]).toBe("https://registry.npmjs.org/tiny-stdio-mcp-server/-/tiny-stdio-mcp-server-0.1.40.tgz");
    expect(readPackageJson("package.json").bundleDependencies).not.toContain("tiny-stdio-mcp-server");
    expect(dependencies).not.toHaveProperty("poe-code");
  });

  it("does not publish removed cloud-runtime dependencies", () => {
    expect(readPackageJson("package.json").dependencies).not.toHaveProperty("e2b");
    expect(readPackageJson("package.json").devDependencies).not.toHaveProperty(
      "@poe-code/runner-e2b"
    );
  });

  it("bundles unpublished workspace dependencies for standalone toolcraft packages", () => {
    const packagesToCheck = [
      "packages/toolcraft/package.json",
      "packages/toolcraft-openapi/package.json"
    ];

    expect(
      packagesToCheck.flatMap((relativePath) => {
        const pkg = readPackageJson(relativePath);
        return getUnbundledWorkspaceDeps(pkg).map((name) => `${relativePath}:${name}`);
      })
    ).toEqual([]);
  });

  it("uses Toolcraft's public auth-store export", () => {
    const openApiPackage = readPackageJson("packages/toolcraft-openapi/package.json");

    expect(openApiPackage.dependencies?.["auth-store"]).toBeUndefined();
    expect(openApiPackage.optionalDependencies?.["auth-store"]).toBeUndefined();
    expect(openApiPackage.bundleDependencies).not.toContain("auth-store");
  });

  it("declares bundled toolcraft-design as optional in standalone consumers", () => {
    expect(
      readPackageJson("packages/toolcraft/package.json").optionalDependencies?.["toolcraft-design"]
    ).toMatch(/^npm:@poe-platform\/toolcraft-design@\d+\.\d+\.\d+$/);
    expect(
      readPackageJson("packages/toolcraft-openapi/package.json").optionalDependencies?.[
        "toolcraft-design"
      ]
    ).toMatch(/^npm:@poe-platform\/toolcraft-design@\d+\.\d+\.\d+$/);
  });

  it("records repository.directory for standalone toolcraft packages", () => {
    expect(readPackageJson("packages/toolcraft/package.json").repository?.directory).toBe(
      "packages/toolcraft"
    );
    expect(readPackageJson("packages/toolcraft-schema/package.json").repository?.directory).toBe(
      "packages/toolcraft-schema"
    );
    expect(readPackageJson("packages/toolcraft-openapi/package.json").repository?.directory).toBe(
      "packages/toolcraft-openapi"
    );
  });

  it("bundles workspace packages behind toolcraft exports while keeping tiny-mcp-client public", () => {
    const designPackage = readPackageJson("packages/toolcraft-design/package.json");
    const toolcraftPackage = readPackageJson("packages/toolcraft/package.json");

    expect(designPackage).toMatchObject({
      name: "toolcraft-design",
      engines: { node: ">=18.18" },
      files: ["dist", "LICENSE"],
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          import: "./dist/index.js"
        }
      }
    });
    const bundledExports = [
      ["agent-defs", "agent-defs"],
      ["agent-mcp-config", "agent-mcp-config"],
      ["auth-store", "auth-store"],
      ["config-mutations", "config-mutations"],
      ["toolcraft-design", "design"],
      ["frontmatter", "frontmatter"],
      ["process-runner", "process-runner"],
      ["tiny-mcp-client", "tiny-mcp-client"]
    ] as const;

    for (const [packageDir, exportName] of bundledExports) {
      expect(readPackageJson(`packages/${packageDir}/package.json`).private ?? false).toBe(packageDir !== "tiny-mcp-client");
      expect(toolcraftPackage.exports?.[`./${exportName}`]).toEqual({
        types: `./dist/${exportName}.d.ts`,
        import: `./dist/${exportName}.js`
      });
    }

    // Bundled for the human-in-loop runtime only — reachable through
    // toolcraft/human-in-loop, never as their own subpath exports.
    for (const packageDir of ["agent-human-in-loop", "task-list"]) {
      expect(readPackageJson(`packages/${packageDir}/package.json`).private).toBe(true);
    }
    expect(toolcraftPackage.exports?.["./agent-human-in-loop"]).toBeUndefined();
    expect(toolcraftPackage.exports?.["./task-list"]).toBeUndefined();
    expect(toolcraftPackage.exports?.["./human-in-loop"]).toEqual({
      types: "./dist/human-in-loop/index.d.ts",
      import: "./dist/human-in-loop/index.js"
    });
  });

  it("recognizes OAuth errors across the public client and OAuth package", async () => {
    const { OAuthError: ClientError } = await import("tiny-mcp-client");
    const { OAuthError } = await import("mcp-oauth");
    expect(OAuthError.is(new ClientError({ error: "invalid_token" }, 401))).toBe(true);
    expect(ClientError.is(new OAuthError({ error: "invalid_token" }, 401))).toBe(true);
    expect(ClientError.is(new Error("invalid_token"))).toBe(false);
  });
  it("keeps root poe-code exports focused on supported SDK surfaces", () => {
    const root = readPackageJson("package.json");
    expect(Object.keys(root.exports ?? {}).sort()).toEqual([
      ".", "./memory", "./agent", "./credentials", "./config", "./config/testing", "./skills",
      "./remote-execution", "./remote-execution/server", "./remote-execution/providers/*",
      "./safe-bash/falstad", "./safe-bash/falstad/browser",
      "./safe-fs", "./safe-fs/core", "./safe-fs/node", "./safe-fs/node/filesystem",
      "./safe-playwright", "./safe-playwright/adapter"
    ].sort());
    expect(root.files).toContain("dist");
    expect(root.files).toContain("!packages/*/dist/**/*.d.ts");
  });

  it("publishes the superintendent MCP server bin with the root package", () => {
    const rootPackage = readPackageJson("package.json");

    expect(rootPackage.bin?.["poe-superintendent-mcp"]).toBe("dist/bin/poe-superintendent-mcp.js");
    expect(rootPackage.files).not.toContain("packages/superintendent/dist/mcp.js");
  });

  it("publishes only the supported bins", () => {
    const rootPackage = readPackageJson("package.json");

    expect(Object.keys(rootPackage.bin ?? {}).sort()).toEqual([
      "poe",
      "poe-agent",
      "poe-code",


      "poe-superintendent-mcp"
    ]);
  });

  it("does not publish a generic safe-bash MCP server", () => {
    const rootPackage = readPackageJson("package.json");

    expect(rootPackage.exports?.["./safe-bash-mcp"]).toBeUndefined();
    expect(rootPackage.bin?.["poe-safe-bash-mcp"]).toBeUndefined();
    expect(rootPackage.files).not.toContain("packages/safe-bash-command-mcp/dist");
    // Test/build registration does not add a published runtime entry point.
    expect(rootPackage.dependencies?.["safe-bash-command-mcp"]).toBeUndefined();
    expect(rootPackage.devDependencies?.["safe-bash-command-mcp"]).toMatch(/^npm:@poe-platform\/safe-bash-command-mcp@\d+\.\d+\.\d+$/);
    expect(readPackageJson("packages/safe-bash-command-mcp/package.json").private).toBe(true);
  });

  it("keeps dev-only tiny test servers out of the published package", () => {
    const rootPackage = readPackageJson("package.json");

    expect(rootPackage.files).not.toEqual(
      expect.arrayContaining([
        "packages/tiny-oauth-test-server/package.json",
        "packages/tiny-oauth-test-server/dist",
        "packages/tiny-stdio-mcp-test-server/package.json",
        "packages/tiny-stdio-mcp-test-server/dist"
      ])
    );
    expect(rootPackage.dependencies?.["tiny-oauth-test-server"]).toBeUndefined();
    expect(rootPackage.devDependencies?.["tiny-oauth-test-server"]).toMatch(/^npm:@poe-platform\/tiny-oauth-test-server@\d+\.\d+\.\d+$/);
    expect(rootPackage.devDependencies?.["tiny-stdio-mcp-test-server"]).toMatch(/^npm:@poe-platform\/tiny-stdio-mcp-test-server@\d+\.\d+\.\d+$/);
  });

  it("brands the sandboxed JavaScript package as SafeJS", () => {
    const rootPackage = readPackageJson("package.json");
    const safejsPackage = readPackageJson("packages/safe-js/package.json");

    expect(rootPackage.devDependencies?.["@poe-code/agent-script"]).toBeUndefined();
    expect(rootPackage.files).toContain("dist");
    expect(rootPackage.files).not.toContain("packages/safe-js/dist");
    expect(rootPackage.exports).not.toHaveProperty("./safe-js");
    expect(rootPackage.exports).not.toHaveProperty("./safe-js/workerd");
    expect(rootPackage.files).not.toContain("packages/safe-js/dist");
    expect(rootPackage.files).not.toContain("packages/agent-script/dist");
    expect(safejsPackage).toMatchObject({
      name: "@poe-code/safe-js",
      bin: {
        "poe-safejs": "dist/cli.js",
        "poe-safe-js": "dist/cli.js"
      }
    });
  });

  it("brands the maestro package without the agent prefix", () => {
    const rootPackage = readPackageJson("package.json");
    const maestroPackage = readPackageJson("packages/maestro/package.json");

    expect(rootPackage.devDependencies?.["@poe-code/maestro"]).toBe("*");
    expect(rootPackage.devDependencies?.["@poe-code/agent-maestro"]).toBeUndefined();
    expect(rootPackage.files).not.toContain("packages/maestro/dist");
    expect(rootPackage.files).not.toContain("packages/agent-maestro/dist");
    expect(maestroPackage).toMatchObject({
      name: "@poe-code/maestro"
    });
  });

  it("keeps private Python host integrations explicit and Node-only", () => {
    const root = readPackageJson("package.json");
    const standalone = readPackageJson("packages/safe-bash/package.json");
    for (const host of ["node", "docker"]) {
      expect(root.exports?.[`./safe-bash/commands/python/${host}`]).toBeUndefined();
      expect(standalone.exports?.[`./commands/python/${host}`]).toEqual({
        types: {
          workerd: "./dist/node-unavailable.d.ts",
          browser: "./dist/node-unavailable.d.ts",
          default: `./dist/commands/python/${host}.d.ts`
        },
        workerd: null,
        browser: null,
        import: `./dist/commands/python/${host}.js`
      });
    }
  });
});
