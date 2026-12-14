import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import ts from "typescript";
import { createFsFromVolume, Volume } from "memfs";
import { describe, expect, it, vi } from "vitest";
import { readRegistry, runCommand, verifyCloudflareArtifacts, verifyPublication } from "./workflows/verify-safe-publication.mjs";

vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

const version = "0.1.669";
const source = "e63cc14f91e17ffdfb004edd8e72d504a7e91353";
const registry = "https://registry.npmjs.org";
const repository = "https://github.com/poe-platform/poe-code";
const archive = Buffer.from("the exact published archive");
const digest = createHash("sha512").update(archive).digest();
const integrity = `sha512-${digest.toString("base64")}`;
const names = ["safe-fs", "safe-bash"].map(name => `@poe-platform/${name}`);
const safeJsVersion = "1.0.107";
const safeJsSource = "ce653e7789d6e8ab83e9d76c277fc750ba6b4d46";
const toolcraftVersion = "1.0.10";
const toolcraftSource = "b04cb266e2ac50d2afcf19cdbbad8e5bbf2ff692";
const toolcraftNames = ["toolcraft", "toolcraft-schema", "toolcraft-openapi"];
const terminalPilotVersion = "1.0.9";
const terminalPilotSource = "4fcf5d2c94142083cf1a4c9454a921bf10471076";
const terminalPilotNames = ["terminal-pilot", "terminal-pilot-mcp"];
const rootVersion = "20.0.3";
const rootSource = "ad97b69d4d9da521d51aa5a34bef61b6beb67590";

  async function artifacts(files = createFsFromVolume(new Volume()).promises, root = "/consumer/node_modules/@poe-platform/safe-bash") {
    const adapter = "dist/node_modules/@poe-code/safe-playwright-cloudflare";
    const manifest = {
      exports: { "./playwright/cloudflare": { import: "./dist/public/playwright/cloudflare.js", types: "./dist/public/playwright/cloudflare.d.ts" } },
      peerDependencies: { "@cloudflare/playwright": "1.3.6" },
      peerDependenciesMeta: { "@cloudflare/playwright": { optional: true } },
    };
    const contents = {
      "package.json": JSON.stringify(manifest),
      "dist/public/playwright/cloudflare.js": 'export * from "@poe-code/safe-playwright-cloudflare";',
      "dist/public/playwright/cloudflare.d.ts": 'export * from "@poe-code/safe-playwright-cloudflare";',
      [`${adapter}/package.json`]: JSON.stringify({ exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } } }),
      [`${adapter}/dist/index.js`]: "export const createCloudflarePlaywrightAdapter = () => {};",
      [`${adapter}/dist/index.d.ts`]: "export declare function createCloudflarePlaywrightAdapter(): unknown;",
      [`${adapter}/dist/browser-run-code-guest.generated.js`]: "cloudflare:workers browser-user-code.js",
      [`${adapter}/dist/browser-codegen.generated.js`]: "@cloudflare/playwright@1.3.6",
      [`${adapter}/third-party/playwright/LICENSE`]: "Apache License",
      [`${adapter}/third-party/playwright/NOTICE`]: "Microsoft Corporation",
    };
    for (const [filename, content] of Object.entries(contents)) {
      await files.mkdir(join(root, filename, ".."), { recursive: true });
      await files.writeFile(join(root, filename), content);
    }
    return { files: files as unknown as typeof import("node:fs/promises"), root, manifest, adapter };
  }

describe("published Cloudflare artifacts", () => {
  it("accepts a compressed generated guest without searching its encoded bytes as source", async () => {
    const { files, root, adapter } = await artifacts();
    const guest = 'import { WorkerEntrypoint } from "cloudflare:workers"; const filename = "browser-user-code.js";';
    await files.writeFile(join(root, adapter, "dist/browser-run-code-guest.generated.js"),
      `import { createCompressedGuestSource } from "./browser-guest-source.js";\nexport const loadBrowserRunCodeGuestSource = createCompressedGuestSource(${JSON.stringify(gzipSync(guest).toString("base64"))}, ${Buffer.byteLength(guest)});`);
    await verifyCloudflareArtifacts(files, root);
  });

  it("verifies the optional adapter, generated assets and provider notices", async () => {
    const { files, root, adapter } = await artifacts();
    expect(await verifyCloudflareArtifacts(files, root)).toBe(join(root, adapter, "dist/browser-run-code-guest.generated.js"));
  });

  it.each(["package.json", "dist/index.js", "dist/index.d.ts", "dist/browser-run-code-guest.generated.js", "dist/browser-codegen.generated.js", "third-party/playwright/LICENSE", "third-party/playwright/NOTICE"])("rejects a missing bundled adapter asset %s", async filename => {
    const { files, root, adapter } = await artifacts();
    await files.unlink(join(root, adapter, filename));
    await expect(verifyCloudflareArtifacts(files, root)).rejects.toThrow();
  });

  it.each(["dist/public/playwright/cloudflare.js", "dist/public/playwright/cloudflare.d.ts"])("rejects a missing public wrapper %s", async filename => {
    const { files, root } = await artifacts();
    await files.unlink(join(root, filename));
    await expect(verifyCloudflareArtifacts(files, root)).rejects.toThrow();
  });

  it("rejects a provider peer that would be installed by the portable core", async () => {
    const { files, root, manifest } = await artifacts();
    manifest.peerDependenciesMeta["@cloudflare/playwright"].optional = false;
    await files.writeFile(join(root, "package.json"), JSON.stringify(manifest));
    await expect(verifyCloudflareArtifacts(files, root)).rejects.toThrow("optional");
  });
});

function fixture(cloudflare = false, selectedPackage = "safe-bash", withSafeJs = false, withToolcraft = false, withTerminalPilot = false, withPoeCode = false) {
  const names = selectedPackage === "safe-js" ? ["@poe-platform/safe-js", "@poe-platform/safe-fs"] : ["@poe-platform/safe-fs", "@poe-platform/safe-bash"];
  if (withSafeJs) names.push("@poe-platform/safe-js");
  if (withToolcraft) names.push(...toolcraftNames);
  if (withTerminalPilot) names.push(...terminalPilotNames);
  if (withPoeCode) names.push("poe-code");
  const fixturePath = fileURLToPath(new URL("./fixtures/safe-fuse-consumer.mjs", import.meta.url));
  const nativeFixture = fileURLToPath(new URL("./fixtures/native-fuse-consumer.mjs", import.meta.url));
  const terminalFixture = fileURLToPath(new URL("../packages/terminal-pilot/scripts/fuse-consumer.mts", import.meta.url));
  const rootFixture = fileURLToPath(new URL("./fixtures/root-fuse-consumer.mts", import.meta.url));
  const files = createFsFromVolume(Volume.fromJSON({
    [fixturePath]: readFileSync(fixturePath, "utf8"),
    [nativeFixture]: readFileSync(nativeFixture, "utf8"),
    [terminalFixture]: readFileSync(terminalFixture, "utf8"),
    [rootFixture]: readFileSync(rootFixture, "utf8")
  })).promises;
  const metadata = names.map(name => {
    const releaseVersion = selectedPackage === "safe-js" && name === "@poe-platform/safe-fs" ? "1.0.71" : name === "poe-code" ? rootVersion : terminalPilotNames.includes(name) ? terminalPilotVersion : toolcraftNames.includes(name) ? toolcraftVersion : withSafeJs && name === "@poe-platform/safe-js" ? safeJsVersion : version;
    return {
      name, version: releaseVersion,
      gitHead: selectedPackage === "safe-js" && name === "@poe-platform/safe-fs" ? "b".repeat(40) : name === "poe-code" ? rootSource : terminalPilotNames.includes(name) ? terminalPilotSource : toolcraftNames.includes(name) ? toolcraftSource : withSafeJs && name === "@poe-platform/safe-js" ? safeJsSource : source,
      dependencies: selectedPackage === "safe-js" && name === "@poe-platform/safe-js" ? { "@poe-platform/safe-fs": "1.0.71" } : {},
      repository: { type: "git", url: `git+${repository}.git`, ...(name === "poe-code" ? {} : { directory: `packages/${name.split("/").at(-1)}` }) },
      dist: {
        tarball: `${registry}/${name}/-/${name.split("/").at(-1)}-${releaseVersion}.tgz`,
        integrity,
        attestations: { url: `${registry}/-/npm/v1/attestations/${encodeURIComponent(name)}@${releaseVersion}` }
      }
    };
  });
  const metadataUrls = metadata.map(({ name, version }) => `${registry}/${encodeURIComponent(name)}/${version}`);
  const statements = metadata.map(({ name, version, gitHead }) => ({
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: `pkg:npm/${name.replace("@", "%40")}@${version}`, digest: { sha512: digest.toString("hex") } }],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: { buildDefinition: {
      externalParameters: { workflow: { repository, path: name === "poe-code" ? ".github/workflows/release.yml" : terminalPilotNames.includes(name) ? ".github/workflows/release-terminal-pilot.yml" : toolcraftNames.includes(name) ? ".github/workflows/release-toolcraft.yml" : ".github/workflows/release-safe.yml", ref: "refs/heads/main" } },
      resolvedDependencies: [{ uri: `git+${repository}@refs/heads/main`, digest: { gitCommit: gitHead } }]
    } }
  }));
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => {
    const index = metadataUrls.indexOf(url);
    if (index !== -1) return Response.json(metadata[index]);
    const provenanceIndex = metadata.findIndex(item => url === item.dist.attestations.url);
    if (provenanceIndex !== -1) return Response.json({ attestations: [{
      predicateType: "https://slsa.dev/provenance/v1",
      bundle: { dsseEnvelope: { payloadType: "application/vnd.in-toto+json", payload: Buffer.from(JSON.stringify(statements[provenanceIndex])).toString("base64") } }
    }] });
    if (metadata.some(item => url === item.dist.tarball)) return new Response(archive);
    throw new Error(`Unexpected registry request: ${url}`);
  });
  const run = vi.fn(async (command: string, args: string[], options: { cwd: string; env: Record<string, string>; timeout: number }) => {
    if (command !== "npm" && !(command === "bun" && args[0] === "install")) return;
    const manifest = JSON.parse(await files.readFile(join(options.cwd, "package.json"), "utf8") as string);
    const packages: Record<string, unknown> = { "": { dependencies: manifest.dependencies } };
    for (const item of metadata) {
      packages[`node_modules/${item.name}`] = { version: item.version, resolved: item.dist.tarball, integrity: item.dist.integrity };
    }
    if (command === "bun") {
      await files.writeFile(join(options.cwd, "bun.lock"), JSON.stringify({
        lockfileVersion: 2,
        workspaces: { "": packages[""] },
        packages: Object.fromEntries(metadata.map(item => [item.name, [
          `${item.name}@${item.version}`, "", {}, item.dist.integrity
        ]]))
      }));
    } else {
      await files.writeFile(join(options.cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
    }
    for (const item of metadata) {
      const directory = join(options.cwd, "node_modules", item.name);
      await files.mkdir(directory, { recursive: true });
      await files.writeFile(join(directory, "package.json"), JSON.stringify({ name: item.name, version: item.version }));
      if (cloudflare && item.name === "@poe-platform/safe-bash") {
        const { manifest } = await artifacts(files, directory);
        await files.writeFile(join(directory, "package.json"), JSON.stringify({ ...manifest, name: item.name, version: item.version }));
      }
    }
  });
  const sleep = vi.fn(async () => {});
  const log = vi.fn();
  return { metadata, statements, files, fetch, run, sleep, log,
    verify: (overrides = {}) => verifyPublication({ package: selectedPackage, version, source, withSafeJs: withSafeJs ? `${safeJsVersion}@${safeJsSource}` : undefined, withToolcraft: withToolcraft ? `${toolcraftVersion}@${toolcraftSource}` : undefined, withTerminalPilot: withTerminalPilot ? `${terminalPilotVersion}@${terminalPilotSource}` : undefined, withPoeCode: withPoeCode ? `${rootVersion}@${rootSource}` : undefined, workDir: "/out", maxAttempts: 2, retryDelayMs: 1, ...overrides }, {
      files: files as unknown as typeof import("node:fs/promises"), fetch, run,
      sleep: sleep as unknown as typeof import("node:timers/promises").setTimeout, log
    }) };
}

describe("public safe-package verification", () => {
  it.each(["npm", "bun"].flatMap(installer => ["node", "bun"].map(runtime => ({ installer, runtime }))))(
    "rejects a broken installed native filesystem with $installer under $runtime", async ({ installer, runtime }) => {
      const context = fixture();
      const install = context.run.getMockImplementation()!;
      context.run.mockImplementation(async (command, args, options) => {
        if (command === (runtime === "node" ? process.execPath : "bun") &&
            options.cwd.includes(`/${installer}/`) && args.at(-1) === join(options.cwd, "native-fuse-consumer.mjs")) {
          throw new Error("Installed native filesystem cannot load");
        }
        return install(command, args, options);
      });
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Installed native filesystem cannot load");
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      expect(await context.files.readdir("/out")).toEqual([]);
    }
  );

  it.each(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"])(
    "rejects a consumer %s pin that differs from the verified cohort", async field => {
      const context = fixture();
      await context.files.writeFile("/consumer.json", JSON.stringify({
        dependencies: { "@poe-platform/safe-bash": version },
        [field]: { "@poe-platform/safe-bash": "1.0.29" }
      }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow("Consumer @poe-platform/safe-bash: 1.0.29 does not match");
      expect(context.run).not.toHaveBeenCalled();
      expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(context.metadata.map(item =>
        `${registry}/${encodeURIComponent(item.name)}/${item.version}`));
    }
  );

  it("binds the consumer optional dependency that overrides an ordinary dependency", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": "1.0.29" },
      optionalDependencies: { "@poe-platform/safe-bash": version }
    }));
    await context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 });
    expect(context.log.mock.calls.flat().join(" ")).toContain("Consumer manifest package pins match the verified cohort");
  });

  it("rejects a consumer optional dependency overriding a matching ordinary dependency", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version },
      optionalDependencies: { "@poe-platform/safe-bash": "1.0.29" }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow(`Consumer @poe-platform/safe-bash: 1.0.29 does not match ${version}`);
    expect(context.run).not.toHaveBeenCalled();
  });

  it("reports incompatible consumer pins before an archive outage can mask them", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": "1.0.29" }
    }));
    const fetch = context.fetch.getMockImplementation()!;
    context.fetch.mockImplementation(async (url, options) => context.metadata.some(item => item.dist.tarball === url)
      ? new Response(null, { status: 503 }) : fetch(url, options));
    await expect(context.verify({ consumerManifest: "/consumer.json" }))
      .rejects.toThrow("Consumer @poe-platform/safe-bash: 1.0.29 does not match");
    expect(context.sleep).not.toHaveBeenCalled();
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["1.0.29", "^1.0.0", "file:target/safe-fs.tgz"])(
    "rejects an incompatible filesystem peer %s in a consumer adapter", async peer => {
      const context = fixture();
      await context.files.writeFile("/consumer.json", JSON.stringify({
        devDependencies: { "@poe-platform/safe-bash": version },
        peerDependencies: { "@poe-platform/safe-fs": peer },
        peerDependenciesMeta: { "@poe-platform/safe-fs": { optional: true } }
      }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow(`Consumer @poe-platform/safe-fs: ${peer} does not match`);
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it.each([version, "^0.1.600", ">=0.1.600 <1"])(
    "verifies a peer-only consumer with compatible filesystem peer %s", async peer => {
      const context = fixture();
      await context.files.writeFile("/consumer.json", JSON.stringify({
        peerDependencies: { "@poe-platform/safe-fs": peer }
      }));
      await context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 });
      expect(context.log.mock.calls.flat().join(" ")).toContain("Consumer manifest package pins match the verified cohort");
    }
  );

  it("rejects a consumer peer omitted from the verified cohort", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      devDependencies: { "@poe-platform/safe-bash": version },
      peerDependencies: { "poe-code": rootVersion }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer poe-code: package is missing from the verification selection");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["file:target/poe-code.tgz", "^20.0.3", "latest"])(
    "rejects consumer root SDK selection %s instead of qualifying a substitute", async specifier => {
      const context = fixture(false, "safe-bash", false, false, false, true);
      await context.files.writeFile("/consumer.json", JSON.stringify({ dependencies: { "poe-code": specifier } }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow(`Consumer poe-code: ${specifier} does not match`);
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it("rejects a consumer package omitted from the verified cohort", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version, "poe-code": rootVersion }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer poe-code: package is missing from the verification selection");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each([...names, "@poe-platform/safe-js", ...toolcraftNames, ...terminalPilotNames, "poe-code"])(
    "rejects a consumer patch to %s instead of qualifying the unmodified archive", async name => {
      const context = fixture(false, "safe-bash", true, true, true, true);
      const selected = context.metadata.find(item => item.name === name)!;
      await context.files.writeFile("/consumer.json", JSON.stringify({
        dependencies: { "@poe-platform/safe-bash": version },
        patchedDependencies: { [`${name}@${selected.version}`]: "patches/runtime.patch" }
      }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow(`Consumer ${name}@${selected.version}: patched packages cannot be verified against unmodified public archives`);
      expect(context.run).not.toHaveBeenCalled();
      expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(context.metadata.map(item =>
        `${registry}/${encodeURIComponent(item.name)}/${item.version}`));
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    }
  );

  it("keeps unrelated consumer patches outside the selected package check", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version },
      patchedDependencies: { "@electric-sql/pglite@0.6.0": "patches/pglite.patch" }
    }));
    await context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 });
    expect(context.log.mock.calls.flat().join(" ")).toContain("Consumer manifest package pins match the verified cohort");
  });

  it.each([
    { "toolcraft": { "@poe-platform/safe-fs": "1.0.29" } },
    { "@poe-platform/safe-fs@^1": "1.0.29" },
    { "@poe-platform/safe-fs": { ".": "1.0.29" } }
  ])("rejects a conflicting nested or qualified consumer override %j", async overrides => {
    const context = fixture(false, "safe-bash", false, true);
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version }, overrides
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer @poe-platform/safe-fs: 1.0.29 does not match");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each([`npm:@poe-platform/safe-fs@${version}`, "npm:@poe-platform/safe-fs"])("rejects consumer alias %s outside the canonical imports", async specifier => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version, "other-fs": specifier }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer other-fs: use the canonical @poe-platform/safe-fs package name");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["safe-fs", "safe-js", "safe-bash"].flatMap(name => [
    { name, specifier: `npm:@poe-code/${name}@1.0.0` },
    { name, specifier: `${registry}/@poe-code/${name}/-/${name}-1.0.0.tgz` }
  ]))("rejects a consumer alias of the old $name runtime: $specifier", async ({ name, specifier }) => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({ dependencies: {
      "@poe-platform/safe-bash": version, "other-runtime": specifier
    } }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow(`Consumer other-runtime: use the canonical @poe-platform/${name} package name`);
    expect(context.run).not.toHaveBeenCalled();
    expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(context.metadata.map(item =>
      `${registry}/${encodeURIComponent(item.name)}/${item.version}`));
  });

  it.each(["devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"])(
    "rejects an old filesystem alias in consumer %s", async field => {
      const context = fixture();
      const alias = { "other-runtime": "npm:@poe-code/safe-fs@1.0.0" };
      await context.files.writeFile("/consumer.json", JSON.stringify({
        dependencies: { "@poe-platform/safe-bash": version },
        [field]: field === "overrides" ? { parent: alias } : alias
      }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow("Consumer other-runtime: use the canonical @poe-platform/safe-fs package name");
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it.each(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"])(
    "rejects a consumer tarball alias in %s outside the canonical imports", async field => {
      const context = fixture();
      await context.files.writeFile("/consumer.json", JSON.stringify({
        dependencies: { "@poe-platform/safe-bash": version },
        [field]: {
          "@poe-platform/safe-bash": version,
          "other-fs": context.metadata[0].dist.tarball
        }
      }));
      await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
        .rejects.toThrow("Consumer other-fs: use the canonical @poe-platform/safe-fs package name");
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["@poe-platform/safe-fs", "@poe-platform/safe-fs/-/safe-fs-1.0.29.tgz"],
    ["@poe-platform/safe-fs", "%40poe-platform%2Fsafe-fs/-/safe-fs-1.0.29.tgz"],
    ["@poe-platform/safe-js", "@poe-platform/safe-js/-/safe-js-1.0.10.tgz"]
  ])("rejects an unselected consumer tarball alias for %s at %s", async (name, archivePath) => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: {
        "@poe-platform/safe-bash": version,
        "other-runtime": `${registry}/${archivePath}`
      }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow(`Consumer other-runtime: use the canonical ${name} package name`);
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each([null, [], true, "manifest"])("rejects invalid consumer manifest %j", async manifest => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify(manifest));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer manifest must be a package.json object");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("rejects unsupported consumer resolution selectors instead of ignoring them", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: { "@poe-platform/safe-bash": version },
      resolutions: { "**/@poe-platform/safe-fs": "1.0.29" }
    }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer **/@poe-platform/safe-fs: unsupported package selector");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("rejects a consumer manifest without any selected direct package", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({ dependencies: { unrelated: "1.0.0" } }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer manifest has no direct packages from the verification selection");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("rejects an invalid direct dependency instead of reading it as nested overrides", async () => {
    const context = fixture();
    await context.files.writeFile("/consumer.json", JSON.stringify({ dependencies: {
      "@poe-platform/safe-bash": version, "@poe-platform/safe-fs": { ".": version }
    } }));
    await expect(context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 }))
      .rejects.toThrow("Consumer @poe-platform/safe-fs:");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["version", "tarball", "alias"])("binds canonical consumer %s pins without injecting SafeFS", async pin => {
    const context = fixture(false, "safe-bash", true, true, true, true);
    await context.files.writeFile("/consumer.json", JSON.stringify({
      dependencies: Object.fromEntries(context.metadata.map(item => [item.name,
        pin === "tarball" ? item.dist.tarball : pin === "alias" ? `npm:${item.name}@${item.version}` : item.version
      ])),
      overrides: Object.fromEntries(context.metadata.map(item => [item.name, item.dist.tarball]))
    }));
    await context.verify({ consumerManifest: "/consumer.json", maxAttempts: 1 });
    expect(context.log.mock.calls.flat().join(" ")).toContain("Consumer manifest package pins match the verified cohort");
    expect(context.run.mock.calls.filter(([command, args]) => command === "npm" && args[0] === "install")).toHaveLength(1);
    for (const [command, args] of context.run.mock.calls) {
      if (command === "npm" && args[0] === "install") expect(args).not.toContain(`@poe-platform/safe-fs@${version}`);
    }
  });

  it.each([...names, "@poe-platform/safe-js", ...toolcraftNames, ...terminalPilotNames, "poe-code"])(
    "rejects %s registry metadata naming a different source than the requested release", async name => {
      const context = fixture(false, "safe-bash", true, true, true, true);
      context.metadata.find(item => item.name === name)!.gitHead = "c".repeat(40);
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("registry source does not match");
      expect(context.run).not.toHaveBeenCalled();
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    }
  );

  it("verifies the exact SafeFS archive required by standalone SafeJS without injecting it", async () => {
    const context = fixture(false, "safe-js");
    await context.verify({ maxAttempts: 1 });
    const dependency = context.metadata[1];
    expect(context.fetch).toHaveBeenCalledWith(dependency.dist.tarball, expect.anything());
    expect(context.fetch).toHaveBeenCalledWith(dependency.dist.attestations.url, expect.anything());
    expect(context.log.mock.calls.flat().join(" ")).toContain(`source ${dependency.gitHead}`);
    for (const [command, args] of context.run.mock.calls) {
      if (command === "npm" && args[0] === "install") expect(args).not.toContain("@poe-platform/safe-fs@1.0.71");
    }
  });

  it.each(["dependencies", "optionalDependencies", "peerDependencies"])(
    "rejects incompatible release %s before downloading archives", async field => {
      const context = fixture(false, "safe-bash", true);
      Object.assign(context.metadata[2], { [field]: { "@poe-platform/safe-fs": "1.0.115" } });
      const fetch = context.fetch.getMockImplementation()!;
      context.fetch.mockImplementation(async (url, options) => context.metadata.some(item => item.dist.tarball === url)
        ? new Response(null, { status: 503 }) : fetch(url, options));
      await expect(context.verify()).rejects.toThrow(
        `@poe-platform/safe-js@${safeJsVersion}: ${field}.@poe-platform/safe-fs requires 1.0.115, selected ${version}`
      );
      expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(context.metadata.map(item =>
        `${registry}/${encodeURIComponent(item.name)}/${item.version}`));
      expect(context.run).not.toHaveBeenCalled();
      expect(context.sleep).not.toHaveBeenCalled();
    }
  );

  it.each([version, "^0.1.600", `npm:@poe-platform/safe-fs@${version}`, `${registry}/@poe-platform/safe-fs/-/safe-fs-${version}.tgz`])(
    "verifies compatible release dependency %s without injecting SafeFS", async pin => {
      const context = fixture(false, "safe-bash", true);
      context.metadata[2].dependencies["@poe-platform/safe-fs"] = pin;
      await context.verify({ maxAttempts: 1 });
      for (const [command, args] of context.run.mock.calls) {
        if (command === "npm" && args[0] === "install") expect(args).not.toContain(`@poe-platform/safe-fs@${version}`);
      }
    }
  );

  it("rejects root SDK requirements incompatible with the selected shell", async () => {
    const context = fixture(false, "safe-bash", false, false, false, true);
    Object.assign(context.metadata[2].dependencies, { "@poe-platform/safe-bash": "1.0.115" });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(
      `poe-code@${rootVersion}: dependencies.@poe-platform/safe-bash requires 1.0.115, selected ${version}`
    );
    expect(context.run).not.toHaveBeenCalled();
  });

  it("uses an optional dependency in place of the same ordinary dependency", async () => {
    const context = fixture(false, "safe-bash", true);
    context.metadata[2].dependencies["@poe-platform/safe-fs"] = "1.0.115";
    Object.assign(context.metadata[2], { optionalDependencies: { "@poe-platform/safe-fs": version } });
    await context.verify({ maxAttempts: 1 });
  });

  it.each(["archive", "source", "workflow", "pin"])("rejects standalone SafeJS with an invalid SafeFS %s", async defect => {
    const context = fixture(false, "safe-js");
    const request = context.fetch.getMockImplementation()!;
    if (defect === "archive") context.fetch.mockImplementation(async (url, options) =>
      url === context.metadata[1].dist.tarball ? new Response("corrupt dependency") : request(url, options));
    if (defect === "source") context.statements[1].predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = source;
    if (defect === "workflow") context.statements[1].predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/release.yml";
    if (defect === "pin") context.metadata[0].dependencies["@poe-platform/safe-fs"] = "^1.0.71";
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow();
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["npm", "bun"])("rejects standalone SafeJS resolving the wrong SafeFS with %s", async installer => {
    const context = fixture(false, "safe-js");
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === installer && args[0] === "install") {
        await context.files.writeFile(join(options.cwd, "node_modules/@poe-platform/safe-fs/package.json"),
          JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.72" }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("installed identity differs");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["npm", "bun"].flatMap(installer => ["missing", "wrong version"].map(defect => ({ installer, defect }))))(
    "rejects $installer resolving a $defect SafeFS dependency instead of supplying it", async ({ installer, defect }) => {
      const context = fixture();
      const install = context.run.getMockImplementation()!;
      context.run.mockImplementation(async (command, args, options) => {
        const output = await install(command, args, options);
        if (command !== installer || args[0] !== "install") return output;
        const manifest = JSON.parse(await context.files.readFile(join(options.cwd, "package.json"), "utf8") as string);
        // A broken Bash manifest cannot resolve the matching filesystem on its
        // own. An explicitly injected SafeFS dependency would conceal this.
        if (!manifest.dependencies["@poe-platform/safe-fs"]) {
          const directory = join(options.cwd, "node_modules/@poe-platform/safe-fs");
          if (defect === "missing") await context.files.rm(directory, { recursive: true });
          else await context.files.writeFile(join(directory, "package.json"),
            JSON.stringify({ name: "@poe-platform/safe-fs", version: "0.0.1" }));
        }
        return output;
      });
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(defect === "missing" ? "ENOENT" : "installed identity differs");
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      expect(await context.files.readdir("/out")).toEqual([]);
    }
  );

  it.each([
    ["valid", ""],
    ["rm /remove-file", "Ordinary rm must remove"],
    ["rm -rf /remove-directory", "Ordinary rm must remove"],
    ["trash-put /trash-file", "Explicit trash must invoke"],
    ["rm invokes trash", "Ordinary rm must not invoke trash"]
  ])("checks standalone shell removal semantics: %s", async (defect, message) => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    const { Shell } = await import("@poe-platform/safe-bash");
    const exec = Shell.prototype.exec;
    const spy = vi.spyOn(Shell.prototype, "exec").mockImplementation(async function (...args) {
      if (args[0] === defect) return { exitCode: 0, stdout: "", stderr: "" };
      if (defect === "rm invokes trash" && args[0] === "rm /remove-file") {
        await exec.call(this, "trash-list");
      }
      return exec.apply(this, args);
    });
    let checked = 0;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== process.execPath || !args.includes("--eval")) return output;
      checked++;
      const source = args.at(-1)!;
      const modules = new Map<string, unknown>([["./fuse-consumer.mjs", {}]]);
      for (const statement of ts.createSourceFile("smoke.mjs", source, ts.ScriptTarget.ESNext, true).statements) {
        if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
          const specifier = statement.moduleSpecifier.text;
          modules.set(specifier, await import(specifier));
        }
      }
      const compiled = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
      } }).outputText;
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      await new AsyncFunction("require", "exports", compiled)((specifier: string) => {
        if (!modules.has(specifier)) throw new Error(`Unexpected smoke import: ${specifier}`);
        return modules.get(specifier);
      }, {});
      return output;
    });
    try {
      if (defect === "valid") {
        await context.verify({ maxAttempts: 1 });
        expect(checked).toBe(2);
      } else {
        await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(message);
        expect(checked).toBe(1);
        expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      }
    } finally {
      spy.mockRestore();
    }
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js", "cohort"].flatMap(selectedPackage =>
    (selectedPackage === "cohort"
      ? ["valid", "root filesystem any", "root shell any", "root module any", "toolcraft filesystem any", "installer filesystem any"]
      : ["valid", "filesystem any", "inode bigint", "handle identity", "consumer filesystem any", "legacy FileSystem", "legacy FileDescriptor", "legacy FileSystemCapabilities"])
      .map(defect => ({ selectedPackage, defect }))))(
    "type-checks installed declaration safety: $selectedPackage $defect", async ({ selectedPackage, defect }) => {
      const cohort = selectedPackage === "cohort";
      const context = fixture(false, cohort ? "safe-bash" : selectedPackage, false, cohort, cohort, cohort);
      const install = context.run.getMockImplementation()!;
      let checked = 0;
      context.run.mockImplementation(async (command, args, options) => {
        const output = await install(command, args, options);
        if (args.at(-1) !== "consumer.mts") return output;
        checked++;
        const filename = join(options.cwd, "consumer.mts");
        const source = await context.files.readFile(filename, "utf8") as string;
        const declarations = `
          ${defect.startsWith("legacy ") ? `export interface ${defect.slice("legacy ".length)} {}` : ""}
          declare const inode: unique symbol, file: unique symbol, directory: unique symbol;
          type Inode = ${defect === "inode bigint" ? "bigint" : "{ readonly [inode]: true }"};
          type File = { readonly [file]: true };
          type Directory = ${defect === "handle identity" ? "File" : "{ readonly [directory]: true }"};
          export interface FuseFileSystem {
            root: Inode;
            getattr(ino: Inode): Promise<void>;
            open(ino: Inode, options: { access: "read" }): Promise<File>;
            opendir(ino: Inode): Promise<Directory>;
            read(ino: Inode, handle: File, offset: bigint, size: number): Promise<Uint8Array>;
            readdir(ino: Inode, handle: Directory, offset: bigint, size: number): Promise<void>;
          }
          export declare const fs: ${defect === "filesystem any" ? "any" : "FuseFileSystem"};
          export declare function readFuseFile(fs: FuseFileSystem, path: string): Promise<Uint8Array>;
          export declare class Shell {
            constructor(options: { fs: ${defect === "consumer filesystem any" ? "any" : "FuseFileSystem"} });
            exec(command: string): Promise<void>;
            use(plugin: object): Shell;
          }
          export declare const consumer: Shell;
          export declare function makeFsModule(options: { adapter: ${defect === "consumer filesystem any" ? "any" : "FuseFileSystem"} }): Shell;
          export declare function run(source: string, options: { modules: { fs: Shell } }): Promise<void>;
          export declare const rootFs: ${defect === "root filesystem any" ? "any" : "FuseFileSystem"};
          export declare class RootShell {
            constructor(options: { fs: ${defect === "root shell any" ? "any" : "FuseFileSystem"} });
          }
          export declare function rootFsModule(options: { adapter: ${defect === "root module any" ? "any" : "FuseFileSystem"} }): Shell;
          export declare const toolcraftFs: ${defect === "toolcraft filesystem any" ? "any" : "FuseFileSystem"};
          export declare const toolcraftPlugin: object;
          export declare const services: { terminalPilotInstaller?: { fs?: ${defect === "installer filesystem any" ? "any" : "FuseFileSystem"} } };
          export declare const terminalPilotGroup: object;
          export declare function defineGroup(options: { name: string; children: object[] }): object;
        `;
        const compilerOptions: ts.CompilerOptions = {
          strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext, lib: ["lib.es2022.d.ts"]
        };
        const host = ts.createCompilerHost(compilerOptions);
        const getSourceFile = host.getSourceFile.bind(host);
        host.getSourceFile = (file, languageVersion, ...rest) => file === filename
          ? ts.createSourceFile(file, source, languageVersion, true)
          : file === "/installed.d.ts" ? ts.createSourceFile(file, declarations, languageVersion, true)
            : getSourceFile(file, languageVersion, ...rest);
        host.resolveModuleNames = names => names.map(() => ({ resolvedFileName: "/installed.d.ts" }));
        const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([filename], compilerOptions, host));
        if (diagnostics.length) throw new Error(diagnostics.map(diagnostic =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")).join("\n"));
        return output;
      });
      if (defect === "valid") {
        await context.verify({ maxAttempts: 1 });
        expect(checked).toBe(2);
      } else {
        await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Unused '@ts-expect-error' directive");
        expect(checked).toBe(1);
        expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      }
      expect(await context.files.readdir("/out")).toEqual([]);
    }
  );

  it.each(["consumer", "home", "manifest"])("does not carry npm %s state into the Bun consumer", async state => {
    const context = fixture();
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const filename = state === "manifest"
        ? join(options.cwd, "package.json")
        : join(state === "home" ? options.env.HOME : options.cwd, "npm-generated");
      if (command === "npm" && args[0] === "install") {
        if (state === "manifest") {
          const manifest = JSON.parse(await context.files.readFile(filename, "utf8") as string);
          manifest.imports = { "#generated": "./npm-generated.mjs" };
          await context.files.writeFile(filename, JSON.stringify(manifest));
        } else {
          await context.files.writeFile(filename, "npm lifecycle output");
        }
      }
      if (command === "bun" && args[0] === "install") {
        if (state === "manifest") {
          const manifest = JSON.parse(await context.files.readFile(filename, "utf8") as string);
          expect(manifest).not.toHaveProperty("imports");
          expect(manifest.dependencies).toEqual({ "@poe-platform/safe-bash": version });
        } else {
          await expect(context.files.stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
        }
      }
      return execute(command, args, options);
    });
    await context.verify({ maxAttempts: 1 });
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["npm", "bun"])("resolves and installs with one fresh %s command", async installer => {
    const context = fixture();
    await context.verify({ maxAttempts: 1 });
    const calls = context.run.mock.calls.filter(([command, args]) =>
      command === installer && ["install", "ci"].includes(args[0]));
    expect(calls).toHaveLength(1);
    expect(calls[0][1][0]).toBe("install");
    expect(calls[0][1]).not.toContain("--package-lock-only");
    expect(calls[0][1]).not.toContain("--lockfile-only");
    expect(calls[0][1]).not.toContain("--frozen-lockfile");
  });

  it("verifies the root SDK alongside all published cohorts", async () => {
    const context = fixture(false, "safe-bash", true, true, true, true);
    const execute = context.run.getMockImplementation()!;
    const checked: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === "npm" && args[0] === "install") expect(args).toContain(`poe-code@${rootVersion}`);
      if (args.at(-1) === "producer.mts") {
        expect(await context.files.readFile(join(options.cwd, "producer.mts"), "utf8"))
          .toContain('export { fs as rootFs, Shell as RootShell, makeFsModule as rootFsModule } from "./root-fuse-consumer.mjs"');
      }
      if (args.at(-1) === "consumer.mts") {
        const text = await context.files.readFile(join(options.cwd, "consumer.mts"), "utf8");
        expect(text).toContain('const rootCanonical: FuseFileSystem = rootFs');
        expect(text).toContain('new RootShell({ fs: canonical })');
        expect(text).toContain('rootFsModule({ adapter: canonical })');
      }
      if (args.at(-1) === join(options.cwd, "root-fuse-consumer.mts")) {
        expect(await context.files.readFile(join(options.cwd, "root-fuse-consumer.mts"), "utf8"))
          .toBe(readFileSync(new URL("./fixtures/root-fuse-consumer.mts", import.meta.url), "utf8"));
        expect(args).toEqual(command === "bun"
          ? ["--no-install", "--no-env-file", join(options.cwd, "root-fuse-consumer.mts")]
          : ["--permission", "--allow-fs-read=" + options.cwd, join(options.cwd, "root-fuse-consumer.mts")]);
        checked.push(command === "bun" ? "bun" : "node");
      }
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(checked).toEqual(["node", "bun", "node", "bun"]);
    expect(context.fetch).toHaveBeenCalledWith(`${registry}/poe-code/${rootVersion}`, expect.anything());
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["workflow", "source", "directory"])("rejects root SDK metadata with the wrong %s", async field => {
    const context = fixture(false, "safe-bash", false, false, false, true);
    const index = context.metadata.findIndex(item => item.name === "poe-code");
    if (field === "directory") context.metadata[index].repository.directory = "packages/poe-code";
    else if (field === "workflow") context.statements[index].predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/release-safe.yml";
    else context.statements[index].predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = source;
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(field === "directory" ? "metadata identity" : "provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["npm", "bun"].flatMap(installer => ["runtime", "producer.mts", "consumer.mts"].map(stage => ({ installer, stage }))))(
    "rejects root SDK $stage failures in the $installer installation and cleans up", async ({ installer, stage }) => {
      const context = fixture(false, "safe-bash", false, false, false, true);
      const execute = context.run.getMockImplementation()!;
      let currentInstaller = "npm";
      context.run.mockImplementation(async (command, args, options) => {
        const output = await execute(command, args, options);
        if (command === "bun" && args[0] === "install") currentInstaller = "bun";
        const target = stage === "runtime" ? join(options.cwd, "root-fuse-consumer.mts") : stage;
        if (currentInstaller === installer && args.at(-1) === target) throw new Error("Root SDK consumer failed");
        return output;
      });
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Root SDK consumer failed");
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      expect(await context.files.readdir("/out")).toEqual([]);
    }
  );

  it.each(["", rootVersion, `${rootVersion}@main`, `latest@${rootSource}`, `${rootVersion}@${rootSource}@extra`])(
    "rejects a non-exact root SDK selection %s before registry access", async withPoeCode => {
      const context = fixture();
      await expect(context.verify({ withPoeCode })).rejects.toThrow();
      expect(context.fetch).not.toHaveBeenCalled();
    }
  );

  it("requires the SafeFS/Bash pair for the root SDK consumer", async () => {
    const context = fixture(false, "safe-js");
    await expect(context.verify({ withPoeCode: `${rootVersion}@${rootSource}` })).rejects.toThrow("requires the SafeFS/Safe Bash release");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it.each(["npm", "bun"])("builds TerminalPilot native dependencies during the fresh %s install", async installer => {
    const context = fixture(false, "safe-bash", false, false, true);
    await context.verify({ maxAttempts: 1 });
    const calls = context.run.mock.calls.filter(([command, args]) => command === installer && args[0] === "install");
    expect(calls).toHaveLength(1);
    const installation = calls[0];
    expect(installation[1]).not.toContain("--ignore-scripts");
    expect(installation[2].env.HOME).toBe(join(installation[2].cwd, "../home"));
  });

  it("verifies TerminalPilot and MCP with the safe trio and Toolcraft in both installed layouts", async () => {
    const context = fixture(false, "safe-bash", true, true, true);
    const execute = context.run.getMockImplementation()!;
    const checked: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === "npm" && args[0] === "install") {
        for (const name of terminalPilotNames) expect(args).toContain(`${name}@${terminalPilotVersion}`);
      }
      if (args.at(-1) === "producer.mts") {
        const text = await context.files.readFile(join(options.cwd, "producer.mts"), "utf8");
        expect(text).toContain('from "./terminal-pilot-consumer.mjs"');
        expect(text).toContain("new Shell({ fs: services.terminalPilotInstaller.fs })");
      }
      if (args.at(-1) === "consumer.mts") {
        const text = await context.files.readFile(join(options.cwd, "consumer.mts"), "utf8");
        expect(text).toContain('import { services, terminalPilotGroup } from "./types/producer.mjs"');
        expect(text).toContain('const installerFs: FuseFileSystem = services.terminalPilotInstaller.fs');
        expect(text).toContain('defineGroup({ name: "consumer", children: [terminalPilotGroup] })');
      }
      if (args.at(-1) === join(options.cwd, "terminal-pilot-consumer.mts")) {
        const text = await context.files.readFile(join(options.cwd, "terminal-pilot-consumer.mts"), "utf8");
        expect(text).toContain('from "terminal-pilot-mcp"');
        expect(text).toContain('children: [install, uninstall, mcpGroup]');
        expect(text).toContain("await install.handler(");
        expect(text).toContain("await uninstall.handler(");
        if (command === "bun") expect(args).toEqual(["--no-install", "--no-env-file", join(options.cwd, "terminal-pilot-consumer.mts")]);
        else expect(args).toEqual(["--permission", "--allow-fs-read=" + options.cwd, "--allow-addons", join(options.cwd, "terminal-pilot-consumer.mts")]);
        expect(options.env).not.toHaveProperty("NODE_OPTIONS");
        checked.push(command === "bun" ? "bun" : "node");
      }
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(checked).toEqual(["node", "bun", "node", "bun"]);
    for (const name of terminalPilotNames) expect(context.fetch).toHaveBeenCalledWith(`${registry}/${name}/${terminalPilotVersion}`, expect.anything());
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(terminalPilotNames.flatMap(name => ["workflow", "source"].map(field => ({ name, field }))))(
    "rejects $name provenance with the wrong $field", async ({ name, field }) => {
      const context = fixture(false, "safe-bash", false, false, true);
      const statement = context.statements[context.metadata.findIndex(item => item.name === name)];
      if (field === "workflow") statement.predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/release-safe.yml";
      else statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = source;
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it.each(["npm", "bun"].flatMap(installer => ["runtime", "producer.mts", "consumer.mts"].map(stage => ({ installer, stage }))))(
    "rejects TerminalPilot $stage failures in the $installer installation and cleans up", async ({ installer, stage }) => {
      const context = fixture(false, "safe-bash", false, false, true);
      const execute = context.run.getMockImplementation()!;
      let currentInstaller = "npm";
      context.run.mockImplementation(async (command, args, options) => {
        const output = await execute(command, args, options);
        if (command === "bun" && args[0] === "install") currentInstaller = "bun";
        const target = stage === "runtime" ? join(options.cwd, "terminal-pilot-consumer.mts") : stage;
        if (currentInstaller === installer && args.at(-1) === target) throw new Error("TerminalPilot consumer failed");
        return output;
      });
      await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("TerminalPilot consumer failed");
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
      expect(await context.files.readdir("/out")).toEqual([]);
    }
  );

  it.each(["npm", "bun"])("rejects a SafeFS core bundled inside TerminalPilot in the %s installation", async installer => {
    const context = fixture(false, "safe-bash", false, false, true);
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === installer && args[0] === "install") {
        const directory = join(options.cwd, "node_modules/terminal-pilot/dist/node_modules/@poe-code/safe-fs");
        await context.files.mkdir(directory, { recursive: true });
        await context.files.writeFile(join(directory, "package.json"), JSON.stringify({ name: "@poe-platform/safe-fs", version }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Duplicate SafeFS runtime");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["", terminalPilotVersion, `${terminalPilotVersion}@main`, `latest@${terminalPilotSource}`, `${terminalPilotVersion}@${terminalPilotSource}@extra`])(
    "rejects a non-exact TerminalPilot selection %s before registry access", async withTerminalPilot => {
      const context = fixture();
      await expect(context.verify({ withTerminalPilot })).rejects.toThrow();
      expect(context.fetch).not.toHaveBeenCalled();
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it("requires the SafeFS/Bash pair for the TerminalPilot consumer", async () => {
    const context = fixture(false, "safe-js");
    await expect(context.verify({ withTerminalPilot: `${terminalPilotVersion}@${terminalPilotSource}` })).rejects.toThrow("requires the SafeFS/Safe Bash release");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("verifies the published Toolcraft cohort with the shared SafeFS runtime and types", async () => {
    const context = fixture(false, "safe-bash", true, true);
    const execute = context.run.getMockImplementation()!;
    const checked: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === "npm" && args[0] === "install") {
        for (const name of toolcraftNames) expect(args).toContain(`${name}@${toolcraftVersion}`);
      }
      if (args.includes("--eval")) {
        expect(args.at(-1)).toContain('from "toolcraft/safe-bash"');
        expect(args.at(-1)).toContain('from "toolcraft-schema"');
        expect(args.at(-1)).toContain('from "toolcraft-openapi"');
        expect(args.at(-1)).toContain("assert.equal(safeFs.getFuseRuntimeIdentity(invocation.fs), safeFs.getFuseRuntimeIdentity(toolcraftFs))");
        checked.push(command === "bun" ? "bun" : "node");
      }
      if (args.at(-1) === "producer.mts") {
        const text = await context.files.readFile(join(options.cwd, "producer.mts"), "utf8");
        expect(text).toContain('export const toolcraftFs: ToolcraftInvocation["fs"] = fs');
        expect(text).toContain("export const toolcraftPlugin = toolcraftCommands(");
      }
      if (args.at(-1) === "consumer.mts") {
        const text = await context.files.readFile(join(options.cwd, "consumer.mts"), "utf8");
        expect(text).toContain('import { toolcraftFs, toolcraftPlugin } from "./types/producer.mjs"');
        expect(text).toContain("new Shell({ fs: toolcraftFs }).use(toolcraftPlugin)");
      }
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(checked).toEqual(["node", "bun", "node", "bun"]);
    for (const name of toolcraftNames) {
      expect(context.fetch).toHaveBeenCalledWith(`${registry}/${name}/${toolcraftVersion}`, expect.anything());
    }
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(toolcraftNames)("rejects %s provenance from the wrong publishing workflow", async name => {
    const context = fixture(false, "safe-bash", false, true);
    const index = context.metadata.findIndex(item => item.name === name);
    context.statements[index].predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/release-safe.yml";
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(toolcraftNames)("rejects %s provenance from the wrong source", async name => {
    const context = fixture(false, "safe-bash", false, true);
    const index = context.metadata.findIndex(item => item.name === name);
    context.statements[index].predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = source;
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["npm", "bun"])("rejects duplicate SafeFS bundled by Toolcraft in the %s installation", async installer => {
    const context = fixture(false, "safe-bash", false, true);
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === installer && args[0] === "install") {
        const directory = join(options.cwd, "node_modules/toolcraft/node_modules/@poe-platform/safe-fs");
        await context.files.mkdir(directory, { recursive: true });
        await context.files.writeFile(join(directory, "package.json"), JSON.stringify({ name: "@poe-platform/safe-fs", version }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Duplicate SafeFS runtime");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["runtime", "producer.mts", "consumer.mts"])("rejects Toolcraft %s failures and cleans the consumer", async stage => {
    const context = fixture(false, "safe-bash", false, true);
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (stage === "runtime" ? args.includes("--eval") : args.at(-1) === stage) {
        throw new Error("Toolcraft filesystem contract failed");
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Toolcraft filesystem contract failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["", toolcraftVersion, `${toolcraftVersion}@main`, `latest@${toolcraftSource}`, `${toolcraftVersion}@${toolcraftSource}@extra`])(
    "rejects a non-exact Toolcraft selection %s before registry access", async withToolcraft => {
      const context = fixture();
      await expect(context.verify({ withToolcraft })).rejects.toThrow();
      expect(context.fetch).not.toHaveBeenCalled();
      expect(context.run).not.toHaveBeenCalled();
    }
  );

  it("requires the SafeFS/Bash pair for the Toolcraft shell consumer", async () => {
    const context = fixture(false, "safe-js");
    await expect(context.verify({ withToolcraft: `${toolcraftVersion}@${toolcraftSource}` })).rejects.toThrow("requires the SafeFS/Safe Bash release");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("verifies independently versioned SafeJS alongside the matching SafeFS/Bash pair", async () => {
    const context = fixture(false, "safe-bash", true);
    const execute = context.run.getMockImplementation()!;
    const checked: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === "npm" && args[0] === "install") {
        expect(args).toContain(`@poe-platform/safe-js@${safeJsVersion}`);
      }
      if (args.includes("--eval")) {
        expect(args.at(-1)).toContain('from "@poe-platform/safe-js"');
        expect(args.at(-1)).toContain("new safeBash.Shell({ fs })");
        expect(args.at(-1)).toContain("makeFsModule({ adapter: fs })");
        checked.push(command === "bun" ? "bun" : "node");
      }
      if (args.at(-1) === "producer.mts") {
        const text = await context.files.readFile(join(options.cwd, "producer.mts"), "utf8");
        expect(text).toContain("new Shell({ fs })");
        expect(text).toContain("export const fsModule = makeFsModule({ adapter: fs })");
      }
      if (args.at(-1) === "consumer.mts") {
        const text = await context.files.readFile(join(options.cwd, "consumer.mts"), "utf8");
        expect(text).toContain('import { fsModule } from "./types/producer.mjs"');
        expect(text).toContain("modules: { fs: fsModule }");
      }
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(checked).toEqual(["node", "bun", "node", "bun"]);
    expect(context.fetch).toHaveBeenCalledWith(`${registry}/${encodeURIComponent("@poe-platform/safe-js")}/${safeJsVersion}`, expect.anything());
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a combined SafeJS release whose provenance matches only the Bash source", async () => {
    const context = fixture(false, "safe-bash", true);
    context.statements[2].predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = source;
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["runtime", "producer.mts", "consumer.mts"])("rejects combined %s failures and cleans the installed consumer", async stage => {
    const context = fixture(false, "safe-bash", true);
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (stage === "runtime" ? args.includes("--eval") : args.at(-1) === stage) {
        throw new Error("Combined filesystem contract failed");
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Combined filesystem contract failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    "", safeJsVersion, `${safeJsVersion}@main`, `latest@${safeJsSource}`,
    `${safeJsVersion}@${safeJsSource}@extra`
  ])("rejects a non-exact combined SafeJS selection %s before accessing the registry", async withSafeJs => {
    const context = fixture();
    await expect(context.verify({ withSafeJs })).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
    expect(context.run).not.toHaveBeenCalled();
  });

  it("does not combine SafeJS with another SafeJS release", async () => {
    const context = fixture(false, "safe-js");
    await expect(context.verify({ withSafeJs: `${safeJsVersion}@${safeJsSource}` })).rejects.toThrow("requires the SafeFS/Safe Bash release");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it.each(["npm", "bun"])("rejects duplicate SafeFS brought by SafeJS into the combined %s install", async installer => {
    const context = fixture(false, "safe-bash", true);
    const execute = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await execute(command, args, options);
      if (command === installer && args[0] === "install") {
        const directory = join(options.cwd, "node_modules/@poe-platform/safe-js/node_modules/@poe-platform/safe-fs");
        await context.files.mkdir(directory, { recursive: true });
        await context.files.writeFile(join(directory, "package.json"), JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.71" }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Duplicate SafeFS runtime");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("reports installed compiler diagnostics when verification fails", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (args.includes("producer.mts")) {
        throw Object.assign(new Error("Command failed: node tsc6"), { stdout: "producer.mts: error TS2742: inaccessible FUSE type\n" });
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("error TS2742: inaccessible FUSE type");
  });

  it.each(["safe-bash", "safe-js"])("checks strict %s types using only each installed compiler and emitted declarations", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    const compilations: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === "npm" && args[0] === "install") {
        const manifest = JSON.parse(await context.files.readFile(join(options.cwd, "package.json"), "utf8") as string);
        expect(manifest.devDependencies).toEqual({
          typescript: "https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz",
          "@types/node": "https://registry.npmjs.org/@types/node/-/node-25.9.4.tgz"
        });
      }
      const stage = args.at(-1);
      if (stage !== "producer.mts" && stage !== "consumer.mts") return output;
      compilations.push(stage);
      expect(command).toBe(process.execPath);
      expect(args).toEqual(expect.arrayContaining([
        "--permission", "--allow-fs-read=" + options.cwd, "--allow-fs-write=" + options.cwd,
        join(options.cwd, "node_modules/typescript/bin/tsc6"), "--module", "NodeNext", "--target", "ES2022",
        "--strict", "--noEmitOnError", "--types", "node"
      ]));
      expect(args).not.toContain("--skipLibCheck");
      expect(options.env).toEqual({
        PATH: "", HOME: join(options.cwd, "../home"), TMPDIR: join(options.cwd, ".."),
        npm_config_userconfig: join(options.cwd, "../user.npmrc"),
        npm_config_globalconfig: join(options.cwd, "../global.npmrc")
      });
      expect(options.timeout).toBe(30_000);
      const source = await context.files.readFile(join(options.cwd, stage), "utf8");
      if (stage === "producer.mts") {
        expect(args).toEqual(expect.arrayContaining(["--declaration", "--emitDeclarationOnly", "--outDir", "types"]));
        expect(source).toContain("export const fs = createMemoryFuseFileSystem()");
        expect(source).toContain(selectedPackage === "safe-js" ? "makeFsModule({ adapter: fs })" : "new Shell({ fs })");
        await expect(context.files.stat(join(options.cwd, "types"))).rejects.toMatchObject({ code: "ENOENT" });
        await context.files.mkdir(join(options.cwd, "types"));
        await context.files.writeFile(join(options.cwd, "types/producer.d.mts"), "emitted declarations");
      } else {
        expect(args).toContain("--noEmit");
        expect(source).toContain('from "./types/producer.mjs"');
        expect(source).toContain("const canonical: FuseFileSystem = fs");
        expect(source).toContain(selectedPackage === "safe-js" ? "modules: { fs: consumer }" : "const shell: Shell = consumer");
        expect(await context.files.readFile(join(options.cwd, "types/producer.d.mts"), "utf8")).toBe("emitted declarations");
      }
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(compilations).toEqual(["producer.mts", "consumer.mts", "producer.mts", "consumer.mts"]);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    ["safe-bash", "npm", "producer"], ["safe-bash", "npm", "consumer"],
    ["safe-bash", "bun", "producer"], ["safe-bash", "bun", "consumer"],
    ["safe-js", "npm", "producer"], ["safe-js", "npm", "consumer"],
    ["safe-js", "bun", "producer"], ["safe-js", "bun", "consumer"]
  ])("rejects %s when the %s installed %s declarations fail", async (selectedPackage, installer, stage) => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    let installed = "npm";
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === "bun" && args[0] === "install") installed = "bun";
      if (installed === installer && args.includes(`${stage}.mts`)) {
        throw new Error("installed declarations are incompatible");
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("installed declarations are incompatible");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("accepts Bun's JSONC lock, public tarball dependencies, aliases and nested resolutions", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const filename = join(options.cwd, "bun.lock");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["alias"] = ["@public/helper@1.0.0", "", {}, integrity];
      lock.packages["alias/nested"] = ["nested@1.0.0", `${registry}/nested/-/nested-1.0.0.tgz`, {}, integrity];
      lock.packages["typescript"] = ["@typescript/typescript6@https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz", {}, integrity];
      const json = JSON.stringify(lock);
      await context.files.writeFile(filename, `// Bun lock\n${json.slice(0, -1)},}`);
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run.mock.calls.filter(([, args]) => args.includes("--eval"))).toHaveLength(4);
  });

  it.each(["{", '{"lockfileVersion":99}', '{"lockfileVersion":2}'])("rejects a malformed or unsupported Bun lock %s", async content => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === "bun" && args[0] === "install") {
        await context.files.writeFile(join(options.cwd, "bun.lock"), content);
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Invalid Bun dependency lock");
    expect(context.run.mock.calls.filter(([, args]) => args.includes("--eval"))).toHaveLength(2);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("rejects %s when Bun installation fails", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      if (command === "bun" && args[0] === "install") throw new Error("Bun installation failed");
      return await install(command, args, options);
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Bun installation failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("resolves Bun independently before checking both runtimes with no npm tree or warm cache", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    let bunInstalled = false;
    const consumers: string[] = [];
    context.run.mockImplementation(async (command, args, options) => {
      if (command === "bun" && args[0] === "install") {
        const cache = options.env.BUN_INSTALL_CACHE_DIR;
        await expect(context.files.stat(join(options.cwd, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(context.files.stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
        expect(args).toEqual(expect.arrayContaining(["--ignore-scripts", "--no-cache", `--registry=${registry}`]));
        expect(Object.keys(options.env).sort()).toEqual(["BUN_INSTALL_CACHE_DIR", "HOME", "PATH", "TMPDIR", "npm_config_globalconfig", "npm_config_userconfig"]);
        expect(options.env.TMPDIR).toBe(join(options.cwd, ".."));
        expect(await context.files.readFile(join(options.cwd, ".npmrc"), "utf8")).toBe(
          `registry=${registry}\n@poe-platform:registry=${registry}\n@poe-code:registry=${registry}\n`
        );
        await expect(context.files.stat(join(options.cwd, "package-lock.json"))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(context.files.stat(join(options.cwd, "bun.lock"))).rejects.toMatchObject({ code: "ENOENT" });
        bunInstalled = true;
      }
      const output = await install(command, args, options);
      if (args.includes("--eval")) consumers.push(`${bunInstalled ? "bun" : "npm"}:${command}`);
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(consumers).toEqual([`npm:${process.execPath}`, "npm:bun", `bun:${process.execPath}`, "bun:bun"]);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["version", "integrity", "registry", "missing", "root requirement"])("rejects independent Bun substitution via %s", async defect => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const filename = join(options.cwd, "bun.lock");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      if (defect === "missing") delete lock.packages[names[0]];
      if (defect === "version") lock.packages[names[0]][0] = `${names[0]}@0.0.1`;
      if (defect === "integrity") lock.packages[names[0]][3] = "sha512-substituted";
      if (defect === "registry") lock.packages[names[0]][1] = `${registry}/substituted.tgz`;
      if (defect === "root requirement") lock.workspaces[""].dependencies[names[0]] = "*";
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("installed identity");
    expect(context.run.mock.calls.filter(([, args]) => args.includes("--eval"))).toHaveLength(2);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    ["helper@1.0.0", "https://npm.pkg.github.com/helper.tgz", {}, integrity],
    ["helper@1.0.0", "https://token@registry.npmjs.org/helper.tgz", {}, integrity],
    ["helper@https://example.com/helper.tgz", {}, integrity],
    ["helper@file:../helper", {}],
    ["helper@workspace:../helper", {}],
    ["helper@git+https://github.com/example/helper.git#commit", {}]
  ])("rejects an independently resolved non-public Bun dependency %j", async (...entry) => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const filename = join(options.cwd, "bun.lock");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["public-helper/helper"] = entry;
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Non-public npm dependency");
    expect(context.run.mock.calls.filter(([, args]) => args.includes("--eval"))).toHaveLength(2);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["identity", "duplicate", "local dependency"])("rejects a Bun installation with a different %s", async defect => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const root = join(options.cwd, "node_modules/@poe-platform/safe-bash");
      if (defect === "duplicate") {
        const nested = join(root, "dist/node_modules/embedded-filesystem");
        await context.files.mkdir(nested, { recursive: true });
        await context.files.writeFile(join(nested, "package.json"), JSON.stringify({ name: "@poe-platform/safe-fs", version }));
      } else {
        await context.files.writeFile(join(root, "package.json"), JSON.stringify({
          name: "@poe-platform/safe-bash", version: defect === "identity" ? "0.0.1" : version,
          ...(defect === "local dependency" ? { dependencies: { helper: "file:../helper" } } : {})
        }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(
      defect === "identity" ? "installed identity" : defect === "duplicate" ? "Duplicate SafeFS runtime" : "Local runtime dependency"
    );
    expect(context.run.mock.calls.filter(([, args]) => args.includes("--eval"))).toHaveLength(2);
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("rejects %s when Bun cannot execute the installed consumer", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === "bun" && args.includes("--eval")) throw new Error("Bun installed consumer failed");
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Bun installed consumer failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("executes the same installed %s imports and FUSE fixture in Node and Bun", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || !args.includes("--eval")) return output;
      expect(args).toEqual(["--no-install", "--no-env-file", "--eval", expect.stringContaining('./fuse-consumer.mjs')]);
      expect(await context.files.readFile(join(options.cwd, "fuse-consumer.mjs"), "utf8")).toBe(
        readFileSync(new URL("./fixtures/safe-fuse-consumer.mjs", import.meta.url), "utf8")
      );
      const node = context.run.mock.calls.find(([runtime, , config]) => runtime === process.execPath && config.cwd === options.cwd)!;
      expect(args.at(-1)).toBe(node[1].at(-1));
      expect(options.cwd).toBe(node[2].cwd);
      expect(options.env).toEqual({ ...node[2].env, PATH: process.env.PATH });
      expect(options.timeout).toBe(30_000);
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run.mock.calls.filter(([command, args]) => command === "bun" && args.includes("--eval"))).toHaveLength(2);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("rejects %s when installed FUSE behavior fails", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command === process.execPath && args.at(-1)?.includes('./fuse-consumer.mjs')) {
        expect(await context.files.readFile(join(options.cwd, "fuse-consumer.mjs"), "utf8")).toBe(
          readFileSync(new URL("./fixtures/safe-fuse-consumer.mjs", import.meta.url), "utf8")
        );
        throw new Error("installed FUSE contract failed");
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("installed FUSE contract failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a release that cannot be installed", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      if (command === "npm" && args[0] === "install") throw new Error("registry archive unavailable");
      return await install(command, args, options);
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("registry archive unavailable");
    expect(context.run.mock.calls.every(([command]) => command === "npm")).toBe(true);
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("resolves npm independently with no tree, lock or warm cache before running consumers", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    let installed = false;
    context.run.mockImplementation(async (command, args, options) => {
      if (command !== "npm") {
        expect(installed).toBe(true);
        await install(command, args, options);
        return;
      }
      const cache = args.find(arg => arg.startsWith("--cache="))!.slice("--cache=".length);
      if (args[0] === "install") {
        await expect(context.files.stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(context.files.stat(join(options.cwd, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(context.files.stat(join(options.cwd, "package-lock.json"))).rejects.toMatchObject({ code: "ENOENT" });
        installed = true;
      }
      return await install(command, args, options);
    });
    await context.verify({ maxAttempts: 1 });
    expect(installed).toBe(true);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("verifies the independent %s release without requiring other releases", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    await context.verify({ maxAttempts: 1 });
    const requested = context.fetch.mock.calls.map(([url]) => url);
    const args = context.run.mock.calls[0][1];
    const smoke = context.run.mock.calls[1][1].at(-1)!;
    const excluded = selectedPackage === "safe-js" ? names : ["@poe-platform/safe-js"];
    for (const name of excluded) {
      expect(requested).not.toContain(`${registry}/${encodeURIComponent(name)}/${version}`);
      expect(args).not.toContain(`${name}@${version}`);
      expect(smoke).not.toContain(`from "${name}"`);
    }
    expect(args).toContain(`@poe-platform/${selectedPackage}@${version}`);
    expect(args).not.toContain(`@poe-platform/safe-fs@${version}`);
    expect(context.run.mock.calls[1][1]).toEqual(expect.arrayContaining([
      "--permission", "--allow-fs-read=" + context.run.mock.calls[1][2].cwd
    ]));
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a SafeJS release from another source commit", async () => {
    const context = fixture(false, "safe-js");
    context.statements[0].predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = "a".repeat(40);
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("verifies a frozen branch only when its exact source ref is supplied", async () => {
    const context = fixture();
    const sourceRef = "refs/heads/codex/browser-release-5c41dd1aa754";
    for (const statement of context.statements) {
      statement.predicate.buildDefinition.externalParameters.workflow.ref = sourceRef;
      statement.predicate.buildDefinition.resolvedDependencies[0].uri = `git+${repository}@${sourceRef}`;
    }
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    await context.verify({ sourceRef, maxAttempts: 1 });
    expect(context.run).toHaveBeenCalledTimes(14);
  });

  it.each(["workflow", "dependency", "commit", "archive"])("rejects a frozen branch with mismatched %s", async field => {
    const context = fixture();
    const sourceRef = "refs/heads/codex/browser-release-5c41dd1aa754";
    for (const statement of context.statements) {
      statement.predicate.buildDefinition.externalParameters.workflow.ref = sourceRef;
      statement.predicate.buildDefinition.resolvedDependencies[0].uri = `git+${repository}@${sourceRef}`;
    }
    const definition = context.statements[0].predicate.buildDefinition;
    if (field === "workflow") definition.externalParameters.workflow.ref = "refs/heads/main";
    if (field === "dependency") definition.resolvedDependencies[0].uri = `git+${repository}@refs/heads/main`;
    if (field === "commit") definition.resolvedDependencies[0].digest.gitCommit = "a".repeat(40);
    if (field === "archive") context.statements[0].subject[0].digest.sha512 = "0".repeat(128);
    await expect(context.verify({ sourceRef, maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["main", "refs/heads/", "refs/heads/a..b", "refs/heads/a b", "refs/pull/1/merge"])("rejects invalid source ref %s before network access", async sourceRef => {
    const context = fixture();
    await expect(context.verify({ sourceRef, maxAttempts: 1 })).rejects.toThrow("source ref");
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("runs portable profile imports after verifying published adapter assets", async () => {
    const context = fixture(true);
    await context.verify({ cloudflare: true });
    expect(context.run).toHaveBeenCalledTimes(16);
    expect(context.run.mock.calls[2][1]).toEqual(expect.arrayContaining([
      "--permission", "--allow-fs-read=" + context.run.mock.calls[2][2].cwd
    ]));
    expect(context.run.mock.calls[2][1].join(" ")).toContain("parseBrowserProfile(encodeBrowserProfile");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("fails publication verification if portable profile imports fail", async () => {
    const context = fixture(true);
    const run = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      if (args.join(" ").includes("encodeBrowserProfile")) throw new Error("profile import failed");
      return await run(command, args, options);
    });
    await expect(context.verify({ cloudflare: true, maxAttempts: 1 })).rejects.toThrow("profile import failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
  });
  it("requires adapter artifacts when verifying a Cloudflare release", async () => {
    const context = fixture();
    await expect(context.verify({ cloudflare: true, maxAttempts: 1 })).rejects.toThrow("optional Cloudflare");
    expect(context.run).toHaveBeenCalledTimes(1);
  });
  it("downloads every exact archive, binds provenance, then installs exact registry specs and imports", async () => {
    const context = fixture();
    await context.verify();
    for (const metadata of context.metadata) expect(context.fetch).toHaveBeenCalledWith(metadata.dist.tarball, expect.objectContaining({ redirect: "error" }));
    const [command, args, options] = context.run.mock.calls[0];
    expect(command).toBe("npm");
    expect(args).toContain(`@poe-platform/safe-bash@${version}`);
    expect(args).not.toContain(`@poe-platform/safe-fs@${version}`);
    expect(args).toEqual(expect.arrayContaining(["--prefer-online", "--offline=false", "--prefer-offline=false", "--ignore-scripts", "--workspaces=false", "--fetch-retries=0", `--registry=${registry}`]));
    expect(args.some(arg => arg.endsWith(".tgz"))).toBe(false);
    expect(options).toMatchObject({ env: { HOME: expect.stringContaining("/out/"), npm_config_userconfig: expect.stringContaining("/out/") }, timeout: 120_000 });
    expect(Object.keys(options.env).sort()).toEqual(["HOME", "PATH", "TMPDIR", "npm_config_globalconfig", "npm_config_userconfig"]);
    expect(context.run.mock.calls[1][0]).toBe(process.execPath);
    expect(context.run.mock.calls[1][2].env.PATH).toBe("");
    expect(context.run.mock.calls[2][1].join(" ")).toContain("@poe-platform/safe-bash/commands/");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("never succeeds on metadata 200 plus archive 404", async () => {
    const context = fixture();
    const request = context.fetch.getMockImplementation()!;
    context.fetch.mockImplementation(async url => url.endsWith(".tgz") ? new Response("not propagated", { status: 404 }) : request(url));
    await expect(context.verify()).rejects.toThrow("HTTP 404");
    expect(context.run).not.toHaveBeenCalled();
    expect(context.sleep).toHaveBeenCalledTimes(1);
    expect(context.fetch.mock.calls.filter(([url]) => url.endsWith(".tgz"))).toHaveLength(2);
  });

  it.each([404, 429, 500, 502, 503, 504])("retries registry HTTP %s without changing version, source or identity", async status => {
    const context = fixture();
    const request = context.fetch.getMockImplementation()!;
    let missing = true;
    context.fetch.mockImplementation(async url => {
      if (missing && url.endsWith(".tgz")) { missing = false; return new Response(null, { status }); }
      return request(url);
    });
    await context.verify();
    expect(context.sleep).toHaveBeenCalledTimes(1);
    expect(context.run).toHaveBeenCalledTimes(14);
  });

  it.each(["archive integrity", "metadata source", "provenance source", "invalid JSON"])(
    "does not certify a release after an intermittent %s failure", async defect => {
      const context = fixture();
      const request = context.fetch.getMockImplementation()!;
      const metadata = context.metadata[0];
      const target = defect === "archive integrity" ? metadata.dist.tarball
        : defect === "provenance source" ? metadata.dist.attestations.url
        : `${registry}/${encodeURIComponent(metadata.name)}/${metadata.version}`;
      let failed = false;
      context.fetch.mockImplementation(async url => {
        if (url !== target || failed) return request(url);
        failed = true;
        if (defect === "archive integrity") return new Response("corrupt archive");
        if (defect === "invalid JSON") return new Response("not JSON");
        if (defect === "metadata source") return Response.json({ ...metadata, gitHead: "c".repeat(40) });
        const response = await request(url);
        const attestations = await response.json();
        const envelope = attestations.attestations[0].bundle.dsseEnvelope;
        const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
        statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = "c".repeat(40);
        envelope.payload = Buffer.from(JSON.stringify(statement)).toString("base64");
        return Response.json(attestations);
      });
      await expect(context.verify()).rejects.toThrow("Public verification failed");
      expect(context.sleep).not.toHaveBeenCalled();
      expect(context.run).not.toHaveBeenCalled();
      expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    }
  );

  it.each([400, 401, 403])("does not retry registry HTTP %s as propagation", async status => {
    const context = fixture();
    context.fetch.mockResolvedValue(new Response(null, { status }));
    await expect(context.verify()).rejects.toThrow(`HTTP ${status}`);
    expect(context.fetch).toHaveBeenCalledTimes(1);
    expect(context.sleep).not.toHaveBeenCalled();
    expect(context.run).not.toHaveBeenCalled();
  });

  it("does not let available SafeFS hide the Safe Bash archive's 404", async () => {
    const context = fixture();
    const request = context.fetch.getMockImplementation()!;
    context.fetch.mockImplementation(async url => url === context.metadata[1].dist.tarball ? new Response(null, { status: 404 }) : request(url));
    await expect(context.verify()).rejects.toThrow("HTTP 404");
    expect(context.run).not.toHaveBeenCalled();
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
  });

  it.each(["name", "version", "repository"])("rejects wrong metadata %s", async field => {
    const context = fixture();
    Object.assign(context.metadata[0], { [field]: "unrelated" });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("incorrect metadata identity");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["sha1-AAAA", "sha512-AAAA", "sha512-", "", `sha512-${"!".repeat(88)}`])("rejects unsupported or malformed integrity %s", async value => {
    const context = fixture();
    context.metadata[0].dist.integrity = value;
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("integrity");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("rejects archive bytes that do not match advertised integrity", async () => {
    const context = fixture();
    const request = context.fetch.getMockImplementation()!;
    context.fetch.mockImplementation(async url => url.endsWith(".tgz") ? new Response("corrupt") : request(url));
    await expect(context.verify()).rejects.toThrow("integrity");
    expect(context.run).not.toHaveBeenCalled();
  });

  it.each(["tarball", "integrity"])("pins advertised %s across retries", async field => {
    const context = fixture();
    context.run.mockRejectedValueOnce(Object.assign(new Error("ETARGET"), { stdout: JSON.stringify({ error: { code: "ETARGET" } }) }));
    context.sleep.mockImplementationOnce(async () => {
      if (field === "tarball") context.metadata[0].dist.tarball += "?different-artifact";
      else context.metadata[0].dist.integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
    });
    await expect(context.verify()).rejects.toThrow("identity changed");
    expect(context.run).toHaveBeenCalledTimes(1);
  });

  it.each(["source", "repository", "workflow", "subject", "digest"])("rejects provenance with a different %s", async field => {
    const context = fixture();
    const statement = context.statements[0];
    if (field === "source") statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = "a".repeat(40);
    if (field === "repository") statement.predicate.buildDefinition.externalParameters.workflow.repository = "https://github.com/other/repo";
    if (field === "workflow") statement.predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/other.yml";
    if (field === "subject") statement.subject[0].name = "pkg:npm/unrelated@1.0.0";
    if (field === "digest") statement.subject[0].digest.sha512 = "0".repeat(128);
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("provenance");
    expect(context.run).not.toHaveBeenCalled();
  });

  it("retries stale npm resolution with a fresh consumer and empty cache", async () => {
    const context = fixture();
    context.run.mockRejectedValueOnce(Object.assign(new Error("npm ETARGET"), { stdout: JSON.stringify({ error: { code: "ETARGET" } }) }));
    await context.verify();
    const calls = context.run.mock.calls.filter(([command, args]) => command === "npm" && args[0] === "install");
    expect(calls).toHaveLength(2);
    expect(calls[0][2].cwd).not.toBe(calls[1][2].cwd);
    expect(calls[0][1].find(arg => arg.startsWith("--cache="))).not.toBe(calls[1][1].find(arg => arg.startsWith("--cache=")));
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("fails after bounded package-manager download failures without trying imports", async () => {
    const context = fixture();
    context.run.mockRejectedValue(Object.assign(new Error("npm E404: registry archive unavailable"), { stdout: JSON.stringify({ error: { code: "E404" } }) }));
    await expect(context.verify()).rejects.toThrow("E404");
    expect(context.run).toHaveBeenCalledTimes(2);
    expect(context.run.mock.calls.every(([command]) => command === "npm")).toBe(true);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["ERESOLVE", "EINTEGRITY", "E401", "ELIFECYCLE"])("does not retry npm %s as registry propagation", async code => {
    const context = fixture();
    context.run.mockRejectedValueOnce(Object.assign(new Error(code), { stdout: JSON.stringify({ error: { code } }) }));
    await expect(context.verify()).rejects.toThrow(code);
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(context.sleep).not.toHaveBeenCalled();
    expect(context.run.mock.calls[0][1]).toContain("--json");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([undefined, "npm E404", JSON.stringify({ error: { message: "E404" } })])("does not infer propagation from unstructured npm output %s", async stdout => {
    const context = fixture();
    context.run.mockRejectedValueOnce(Object.assign(new Error("npm failed"), { stdout }));
    await expect(context.verify()).rejects.toThrow();
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(context.sleep).not.toHaveBeenCalled();
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["runtime", "declarations", "bun install"])("does not certify a release after an intermittent %s failure", async stage => {
    const context = fixture();
    const run = context.run.getMockImplementation()!;
    let failed = false;
    context.run.mockImplementation(async (command, args, options) => {
      const selected = stage === "runtime" ? args.includes("--eval")
        : stage === "declarations" ? args.includes("--emitDeclarationOnly")
        : command === "bun" && args[0] === "install";
      if (selected && !failed) {
        failed = true;
        throw new Error(stage + " failed");
      }
      return run(command, args, options);
    });
    await expect(context.verify()).rejects.toThrow(stage + " failed");
    expect(context.sleep).not.toHaveBeenCalled();
    expect(context.run.mock.calls.filter(([command, args]) => command === "npm" && args[0] === "install")).toHaveLength(1);
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("enforces the whole-run deadline during an in-flight request", async () => {
    const context = fixture();
    context.fetch.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
    }));
    await expect(context.verify({ timeoutMs: 20 })).rejects.toThrow("Public verification failed");
    expect(context.fetch).toHaveBeenCalledTimes(1);
    expect(context.sleep).not.toHaveBeenCalled();
  });

  it.each(["resolved", "integrity", "version", "link", "manifest", "missing"])("rejects npm substitution via %s", async field => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const lockPath = join(options.cwd, "package-lock.json");
      const lock = JSON.parse(await context.files.readFile(lockPath, "utf8") as string);
      const key = `node_modules/${names[0]}`;
      if (field === "missing") delete lock.packages[key];
      else if (field === "manifest") await context.files.writeFile(join(options.cwd, key, "package.json"), JSON.stringify({ name: names[0], version: "0.0.1" }));
      else lock.packages[key][field] = field === "link" ? true : "substituted";
      await context.files.writeFile(lockPath, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(
      field === "resolved" || field === "link" ? "Non-public npm dependency" : "installed identity"
    );
    expect(context.run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { resolved: "https://npm.pkg.github.com/download/@poe-code/helper/1.0.0/archive" },
    { resolved: "https://example.com/helper.tgz" },
    { resolved: "http://registry.npmjs.org/helper/-/helper-1.0.0.tgz" },
    { resolved: "https://token@registry.npmjs.org/helper/-/helper-1.0.0.tgz" },
    { resolved: "git+https://github.com/example/helper.git#commit" },
    { resolved: "file:../helper.tgz" },
    { resolved: "../helper", link: true },
    { resolved: `${registry}/helper/-/helper-1.0.0.tgz`, link: true },
    { inBundle: true, link: true },
    {},
    { inBundle: true, resolved: "https://example.com/helper.tgz" }
  ])("rejects a transitive dependency outside public npm: %j", async entry => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "package-lock.json");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["node_modules/public-helper/node_modules/transitive-helper"] = { version: "1.0.0", ...entry };
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Non-public npm dependency");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("accepts public npm transitive archives and dependencies carried inside the verified bundle", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "package-lock.json");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["node_modules/public-helper"] = {
        version: "1.0.0", resolved: `${registry}/public-helper/-/public-helper-1.0.0.tgz`, integrity
      };
      lock.packages[`node_modules/${names[1]}/node_modules/bundled-helper`] = { version: "1.0.0", inBundle: true };
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run).toHaveBeenCalledTimes(14);
  });

  it("does not report success when import exits unsuccessfully", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      if (command !== "npm") throw new Error("import failed");
      return await install(command, args, options);
    });
    await expect(context.verify()).rejects.toThrow("import failed");
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    ["safe-bash", "@poe-platform/safe-fs"],
    ["safe-bash", "@poe-code/safe-fs"],
    ["safe-js", "@poe-platform/safe-fs"],
    ["safe-js", "@poe-code/safe-fs"]
  ])("rejects a bundled %s filesystem copy identified as %s even when imports succeed", async (selectedPackage, name) => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      // Bundled package manifests are absent from npm's dependency lock.
      const directory = join(options.cwd, "node_modules/@poe-platform", selectedPackage, "dist/node_modules/embedded-filesystem");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.writeFile(join(directory, "package.json"), JSON.stringify({ name, version }));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Duplicate SafeFS runtime");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["safe-bash", "safe-js"])("accepts %s links to the canonical filesystem", async selectedPackage => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const modules = join(options.cwd, "node_modules");
      const directory = join(modules, "@poe-platform", selectedPackage, "dist/node_modules");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.symlink(join(modules, "@poe-platform/safe-fs"), join(directory, "embedded-filesystem"));
      await context.files.symlink(modules, join(directory, "cycle"));
      await context.files.writeFile(join(directory, "cli.mjs"), "export {};\n");
      await context.files.mkdir(join(modules, ".bin"));
      await context.files.symlink(`../@poe-platform/${selectedPackage}/dist/node_modules/cli.mjs`, join(modules, ".bin/cli"));
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run).toHaveBeenCalledTimes(14);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["npm", "bun"])("rejects a %s filesystem hidden behind a linked manifest", async installer => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== installer || args[0] !== "install") return output;
      const modules = join(options.cwd, "node_modules");
      const directory = join(modules, "@poe-platform/safe-bash/dist/embedded-filesystem");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.symlink(join(modules, "@poe-platform/safe-fs/package.json"), join(directory, "package.json"));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Duplicate SafeFS runtime");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["npm", "bun"])("rejects a %s bundled dependency linked outside the installed tree", async installer => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== installer || args[0] !== "install") return output;
      const directory = join(options.cwd, "node_modules-checkout");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.writeFile(join(directory, "package.json"), JSON.stringify({ name: names[0], version }));
      await context.files.symlink(directory, join(options.cwd, "node_modules/@poe-platform/safe-bash/embedded-filesystem"));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Installed link escapes node_modules");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a local runtime dependency hidden behind a linked helper manifest", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const directory = join(options.cwd, "node_modules/@poe-platform/safe-bash/dist/helper");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.writeFile(join(directory, "manifest.json"), JSON.stringify({
        name: "helper", dependencies: { filesystem: "file:../checkout" }
      }));
      await context.files.symlink("manifest.json", join(directory, "package.json"));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Local runtime dependency");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    ["safe-bash", "dependencies", "file:../safe-fs"],
    ["safe-js", "dependencies", "file:/build/safe-fs.tgz"],
    ["safe-bash", "optionalDependencies", "link:../safe-fs"],
    ["safe-js", "peerDependencies", "workspace:^"],
    ["safe-bash", "dependencies", "../safe-fs"],
    ["safe-js", "optionalDependencies", "./safe-fs.tgz"],
    ["safe-bash", "peerDependencies", "/build/safe-fs"],
    ["safe-js", "dependencies", "~/build/safe-fs"],
    ["safe-bash", "dependencies", "C:\\build\\safe-fs"],
    ["safe-js", "dependencies", "..\\safe-fs"],
    ["safe-bash", "dependencies", " file:../safe-fs "],
    ["safe-js", "dependencies", "."],
    ["safe-bash", "dependencies", ".."]
  ])("rejects published %s %s requiring checkout path %s even when imports succeed", async (selectedPackage, field, specifier) => {
    const context = fixture(false, selectedPackage);
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "node_modules/@poe-platform", selectedPackage, "package.json");
      const manifest = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      // A valid peer must not hide a local dependency with the same name.
      manifest.peerDependencies = { "filesystem-helper": "^1.0.0" };
      manifest[field] = { "filesystem-helper": specifier };
      await context.files.writeFile(filename, JSON.stringify(manifest));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Local runtime dependency");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a bundled helper's local runtime dependency absent from the lockfile", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const directory = join(options.cwd, "node_modules/@poe-platform/safe-bash/dist/node_modules/helper");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.writeFile(join(directory, "package.json"), JSON.stringify({
        name: "helper", dependencies: { "filesystem-helper": "file:../../build" }
      }));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Local runtime dependency");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each([
    ["dependencies", "https://npm.pkg.github.com/helper/-/helper-1.0.0.tgz"],
    ["optionalDependencies", "git+ssh://git@github.com/private/helper.git"],
    ["optionalDependencies", "git+https://github.com/private/helper.git"],
    ["peerDependencies", "github:private/helper"],
    ["dependencies", "private/helper#main"],
    ["optionalDependencies", "git@github.com:private/helper.git"],
    ["peerDependencies", "https://user:password@registry.npmjs.org/helper/-/helper-1.0.0.tgz"],
    ["dependencies", "http://registry.npmjs.org/helper/-/helper-1.0.0.tgz"]
  ])("rejects bundled %s from %s even when absent from the installed lockfile", async (field, specifier) => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const directory = join(options.cwd, "node_modules/@poe-platform/safe-bash/dist/node_modules/helper");
      await context.files.mkdir(directory, { recursive: true });
      await context.files.writeFile(join(directory, "package.json"), JSON.stringify({
        name: "helper", [field]: { "runtime-helper": specifier }
      }));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Non-public runtime dependency");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("accepts public runtime requirements and unused local development dependencies", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "node_modules", names[1], "package.json");
      await context.files.writeFile(filename, JSON.stringify({ name: names[1], version,
        dependencies: { one: "1.2.3", two: "^1.2.3", three: "npm:public-helper@1.2.3", scoped: "npm:@public/helper@^1.0.0", tagged: "latest" },
        optionalDependencies: { four: "https://registry.npmjs.org/public-helper/-/public-helper-1.2.3.tgz" },
        peerDependencies: { five: ">=1.0.0 <2.0.0" },
        devDependencies: { fixture: "file:./test-fixture" }
      }));
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run).toHaveBeenCalledTimes(14);
  });

  it.each(["safe-bash-command-example", "safe-bash-pdf-engine", "safe-bash-contracts"])("rejects an installed bare private requirement %s", async name => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "node_modules", names[1], "package.json");
      await context.files.writeFile(filename, JSON.stringify({ name: names[1], version, dependencies: { [name]: "0.0.1" } }));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Private safe-bash requirement");
    expect(context.run).toHaveBeenCalledTimes(1);
  });

  it.each(["safe-bash-command-example", "@poe-platform/safe-bash-io-engine", "safe-bash-contracts"])("rejects a transitive private installation %s", async name => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "package-lock.json");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages[`node_modules/public-helper/node_modules/${name}`] = {
        version: "0.0.1", resolved: `${registry}/${name}/-/helper-0.0.1.tgz`, integrity
      };
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Private safe-bash installation");
    expect(context.run).toHaveBeenCalledTimes(1);
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["dependencies", "optionalDependencies", "peerDependencies", "lock"])("rejects a private engine in the Bun %s", async field => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const name = "@poe-platform/safe-bash-io-engine";
      if (field === "lock") {
        const filename = join(options.cwd, "bun.lock");
        const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
        lock.packages[`public-helper/${name}`] = [`${name}@0.0.1`, "", {}, integrity];
        await context.files.writeFile(filename, JSON.stringify(lock));
      } else {
        const filename = join(options.cwd, "node_modules", names[1], "package.json");
        await context.files.writeFile(filename, JSON.stringify({ name: names[1], version, [field]: { [name]: "0.0.1" } }));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(
      field === "lock" ? "Private safe-bash installation" : "Private safe-bash requirement"
    );
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it.each(["npm", "bun"].flatMap(installer => [
    "safe-bash-contracts", "@poe-platform/safe-bash-io-engine", "@poe-platform/safe-bash-command-example"
  ].flatMap(name => ["requirement", "lock"].map(location => ({ installer, name, location })))))
  ("rejects a private $name hidden by an alias in the $installer $location", async ({ installer, name, location }) => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== installer || args[0] !== "install") return output;
      if (location === "requirement") {
        const filename = join(options.cwd, "node_modules", names[1], "package.json");
        await context.files.writeFile(filename, JSON.stringify({
          name: names[1], version, dependencies: { helper: `npm:${name}@0.0.1` }
        }));
      } else {
        const filename = join(options.cwd, installer === "npm" ? "package-lock.json" : "bun.lock");
        const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
        if (installer === "npm") {
          lock.packages["node_modules/public-helper/node_modules/helper"] = {
            name, version: "0.0.1", resolved: `${registry}/${name}/-/helper-0.0.1.tgz`, integrity
          };
        } else {
          lock.packages["public-helper/helper"] = [`${name}@0.0.1`, "", {}, integrity];
        }
        await context.files.writeFile(filename, JSON.stringify(lock));
      }
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow(
      location === "requirement" ? "Private safe-bash requirement" : "Private safe-bash installation"
    );
    expect(context.log.mock.calls.flat().join(" ")).not.toContain("Verified");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("rejects a private engine hidden by a Bun tarball alias", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "bun" || args[0] !== "install") return output;
      const filename = join(options.cwd, "bun.lock");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["helper"] = [
        `@poe-platform/safe-bash-io-engine@${registry}/@poe-platform/safe-bash-io-engine/-/safe-bash-io-engine-0.0.1.tgz`, {}, integrity
      ];
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await expect(context.verify({ maxAttempts: 1 })).rejects.toThrow("Private safe-bash installation");
    expect(await context.files.readdir("/out")).toEqual([]);
  });

  it("allows public helpers with similar names in the installed closure", async () => {
    const context = fixture();
    const install = context.run.getMockImplementation()!;
    context.run.mockImplementation(async (command, args, options) => {
      const output = await install(command, args, options);
      if (command !== "npm" || args[0] !== "install") return output;
      const filename = join(options.cwd, "package-lock.json");
      const lock = JSON.parse(await context.files.readFile(filename, "utf8") as string);
      lock.packages["node_modules/public-safe-bash-command-helper"] = {
        version: "1.0.0", resolved: `${registry}/public-safe-bash-command-helper/-/public-safe-bash-command-helper-1.0.0.tgz`, integrity
      };
      await context.files.writeFile(filename, JSON.stringify(lock));
      return output;
    });
    await context.verify({ maxAttempts: 1 });
    expect(context.run).toHaveBeenCalledTimes(14);
  });

  it.each([{ package: "safe-fs" }, { package: "safe-js", cloudflare: true }, { version: "latest" }, { version: "^0.1.669" }, { source: "main" }, { maxAttempts: 0 }, { timeoutMs: Infinity }])("rejects unbounded or non-exact inputs %j", async overrides => {
    const context = fixture();
    await expect(context.verify(overrides)).rejects.toThrow();
    expect(context.fetch).not.toHaveBeenCalled();
  });
});

describe("bounded registry reads", () => {
  it.each(["http://registry.npmjs.org/archive", "https://example.com/archive", "https://user:pass@registry.npmjs.org/archive", "file:///archive"])("rejects non-public-registry URLs %s", async url => {
    const fetch = vi.fn();
    await expect(readRegistry(url, { maxBytes: 8 }, fetch)).rejects.toThrow("registry URL");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([301, 302, 404, 429, 500, 206])("rejects HTTP %s and cancels its body", async status => {
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status }));
    await expect(readRegistry(`${registry}/archive`, { maxBytes: 8 }, fetch)).rejects.toThrow(`HTTP ${status}`);
    expect(cancel).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }));
  });

  it("rejects oversized declared bodies before reading", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { headers: { "content-length": "100" } }));
    await expect(readRegistry(`${registry}/archive`, { maxBytes: 8 }, fetch)).rejects.toThrow("exceeds");
    expect(cancel).toHaveBeenCalled();
  });

  it("bounds streamed bytes even when content-length lies", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.alloc(9)); }, cancel }), { headers: { "content-length": "1" } }));
    await expect(readRegistry(`${registry}/archive`, { maxBytes: 8 }, fetch)).rejects.toThrow("exceeds");
    expect(cancel).toHaveBeenCalled();
  });

  it("passes request and whole-run cancellation to fetch", async () => {
    const controller = new AbortController();
    controller.abort(new Error("deadline"));
    const fetch = vi.fn();
    await expect(readRegistry(`${registry}/archive`, { maxBytes: 8, signal: controller.signal }, fetch)).rejects.toThrow("deadline");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts a stalled response body rather than treating headers as completion", async () => {
    const signal = AbortSignal.timeout(20);
    const fetch = vi.fn(async (_url: string, options: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from("partial"));
        options.signal!.addEventListener("abort", () => controller.error(options.signal!.reason), { once: true });
      }
    })));
    await expect(readRegistry(`${registry}/archive`, { maxBytes: 8, signal }, fetch)).rejects.toThrow();
    expect(signal.aborted).toBe(true);
  });
});

describe("bounded child execution", () => {
  it("preserves a nonzero child exit at the process boundary", async () => {
    const error = Object.assign(new Error("Command failed with exit 7"), { code: 7 });
    vi.mocked(execFile).mockImplementationOnce((...parameters) => {
      expect(parameters.slice(0, 2)).toEqual(["/bin/sh", ["-c", "exit 7"]]);
      expect(parameters[2]).toMatchObject({ timeout: 1_000, maxBuffer: 1_048_576, killSignal: "SIGKILL" });
      const callback = parameters[3] as (error: Error, stdout: string) => void;
      callback(error, "owned failure output");
      return {} as ReturnType<typeof execFile>;
    });
    await expect(runCommand("/bin/sh", ["-c", "exit 7"], { timeout: 1_000 })).rejects.toBe(error);
    expect(error).toHaveProperty("stdout", "owned failure output");
  });

  it("returns successful child output", async () => {
    vi.mocked(execFile).mockImplementationOnce((...parameters) => {
      const callback = parameters[3] as (error: null, stdout: string) => void;
      callback(null, "owned output");
      return {} as ReturnType<typeof execFile>;
    });
    await expect(runCommand("owned-command", [], { timeout: 50 })).resolves.toBe("owned output");
  });

  it("kills a stalled package manager or import", async () => {
    vi.mocked(execFile).mockImplementationOnce((...parameters) => {
      expect(parameters[2]).toMatchObject({ timeout: 50, maxBuffer: 1_048_576, killSignal: "SIGKILL" });
      const callback = parameters[3] as (error: Error, stdout: string) => void;
      callback(Object.assign(new Error("child killed"), { signal: "SIGKILL" }), "");
      return {} as ReturnType<typeof execFile>;
    });
    await expect(runCommand("/bin/sh", ["-c", "while :; do :; done"], { timeout: 50 })).rejects.toMatchObject({ signal: "SIGKILL" });
  });

  it("bounds child output", async () => {
    vi.mocked(execFile).mockImplementationOnce((...parameters) => {
      expect(parameters[2]).toMatchObject({ timeout: 1_000, maxBuffer: 1_048_576, killSignal: "SIGKILL" });
      const callback = parameters[3] as (error: Error, stdout: string) => void;
      callback(Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }), "");
      return {} as ReturnType<typeof execFile>;
    });
    await expect(runCommand("/bin/sh", ["-c", "printf '%2000000s' x"], { timeout: 1_000 })).rejects.toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
  });

  it("the CLI exits nonzero for non-exact versions before touching disk", async () => {
    const argv = process.argv;
    const exitCode = process.exitCode;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const mkdir = vi.fn().mockRejectedValue(new Error("Unexpected filesystem access"));
    try {
      process.argv = [process.execPath, fileURLToPath(new URL("./workflows/verify-safe-publication.mjs", import.meta.url)), "--version", "latest", "--source", source];
      vi.doMock("node:fs/promises", () => ({ mkdir }));
      vi.resetModules();
      await import("./workflows/verify-safe-publication.mjs");
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("exact"));
      expect(mkdir).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("node:fs/promises");
      process.argv = argv;
      process.exitCode = exitCode;
      error.mockRestore();
    }
  });
});

it("bundles the publication-boundary verifier for a CommonJS sandbox", async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./fixtures/safe-packages-publication-boundary.mjs", import.meta.url))],
    bundle: true, write: false, packages: "external", platform: "browser", format: "cjs", target: "es2022",
  });
  expect(result.outputFiles).toHaveLength(1);
});
