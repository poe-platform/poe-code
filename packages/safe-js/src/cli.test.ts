import { createFs, seedFiles, readText } from "../test/native-files.js";
import { mkdirFusePath, writeFuseFile, type FuseFileSystem } from "@poe-platform/safe-fs/core";
let core: FuseFileSystem;
import { EventEmitter } from "node:events";


import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBrokenPipeSink, createSink } from "../test/sinks.js";

vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal(),
  openHostSourceFileSystem: vi.fn(async () => ({ ...core, destroy: async () => {} }))
}));

const { createSandboxClosure, createSandboxPromise } = await import("./interp/values.js");
const { runResources } = await import("./interp/resources.js");
const { runCli } = await import("./cli.js");

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("SafeJS CLI", () => {
  it("removes Git from the default CLI registry", async () => {
    const stdout = createSink();
    const stderr = createSink();
    const exitCode = await runCli(["script.ajs"], {
      cwd: "/repo", adapter: await createFs({ "/repo/script.ajs": 'import { checkpoint } from "git"; return typeof checkpoint;' }),
      stdout,
      stderr
    });
    expect(exitCode).toBe(1);
    expect(stderr.output()).toContain("Unknown module 'git'.");
    expect(stdout.output()).toBe("");
  });

  it("inspects and migrates checkpoints without executing the target", async () => {
    const { dump, run } = await import("./index.js");
    const execution = run("return 1;");
    await execution;
    await seedFiles(core, {
      "/repo/old.ajs": "return 1;",
      "/repo/new.ajs": "return import.meta.migration.count;",
      "/repo/old.json": await dump(execution)
    });
    const stdout = createSink();
    const stderr = createSink();
    expect(
      await runCli(["migrate", "old.json", "--from", "old.ajs", "--inspect"], {
        cwd: "/repo",
        stdout,
        stderr
      })
    ).toBe(0);
    const inspection = JSON.parse(stdout.output()).inspection;
    await seedFiles(core, {
      "/repo/plan.json": JSON.stringify({
        state: { count: 3 },
        reconciliation: {
          checkpointDigest: inspection.checkpointDigest,
          quiescent: true,
          calls: []
        }
      })
    });
    expect(
      await runCli(
        [
          "migrate",
          "old.json",
          "--from",
          "old.ajs",
          "--to",
          "new.ajs",
          "--plan",
          "plan.json",
          "--output",
          "next.json"
        ],
        { cwd: "/repo", stdout: createSink(), stderr }
      )
    ).toBe(0);
    const output = createSink();
    expect(
      await runCli(["new.ajs", "--restore", "next.json"], { cwd: "/repo", stdout: output, stderr })
    ).toBe(0);
    expect(JSON.parse(output.output()).returnValue).toBe(3);
    expect(stderr.output()).toBe("");
  });

  it.each([
    ["migrate"],
    ["migrate", "old.json", "--from"],
    ["migrate", "old.json", "--from", "old.ajs", "--inspect", "--inspect"],
    ["migrate", "old.json", "--unknown"],
    ["migrate", "old.json", "extra.json"]
  ])("rejects invalid migration arguments: %j", async (...args) => {
    const stderr = createSink();
    expect(await runCli(args, { cwd: "/repo", stdout: createSink(), stderr })).toBe(1);
    expect(stderr.output()).not.toBe("");
  });

  it("registers only an explicit environment capability config", async () => {
    await seedFiles(core, {
      "/repo/script.ajs":
        'import {get} from "env"; let denied; try{get("DENIED");}catch(error){denied=error.code;} return [get("TOKEN"),get("EMPTY"),get("MISSING"),denied];',
      "/repo/env.json": JSON.stringify({
        allow: ["TOKEN", "EMPTY", "MISSING"],
        values: { TOKEN: "configured", EMPTY: "" }
      })
    });
    const stdout = createSink();
    const stderr = createSink();
    expect(
      await runCli(["--env-config", "env.json", "script.ajs"], { cwd: "/repo", stdout, stderr })
    ).toBe(0);
    expect(JSON.parse(stdout.output()).returnValue).toEqual([
      "configured",
      "",
      null,
      "ENV_ACCESS_DENIED"
    ]);
    expect(stderr.output()).toBe("");
    expect(
      await runCli(["script.ajs"], { cwd: "/repo", stdout: createSink(), stderr: createSink() })
    ).toBe(1);
  });

  it("accepts environment options through the CLI SDK", async () => {
    await seedFiles(core, { "/repo/script.ajs": 'import {get} from "env"; return get("TOKEN");' });
    const stdout = createSink();
    expect(
      await runCli(["script.ajs"], {
        cwd: "/repo",
        stdout,
        stderr: createSink(),
        env: { allow: ["TOKEN"], values: { TOKEN: "sdk" } }
      })
    ).toBe(0);
    expect(JSON.parse(stdout.output()).returnValue).toBe("sdk");
  });

  it.each(["options-and-file", "custom-module"])(
    "rejects ambiguous environment registration: %s",
    async (mode) => {
      await seedFiles(core, { "/repo/script.ajs": "return true;", "/repo/env.json": '{"allow":[]}' });
      const stderr = createSink();
      const code = await runCli(
        [...(mode === "options-and-file" ? ["--env-config", "env.json"] : []), "script.ajs"],
        {
          cwd: "/repo",
          stdout: createSink(),
          stderr,
          env: { allow: [] },
          ...(mode === "custom-module"
            ? { modulesFor: () => ({ env: { get: () => "unsafe" } }) }
            : {})
        }
      );
      expect(code).toBe(1);
      expect(stderr.output()).toContain(
        mode === "custom-module" ? "already registered" : "not both"
      );
    }
  );

  it("does not grant environment access from script frontmatter", async () => {
    await seedFiles(core, {
      "/repo/script.md":
        '---\nkind: test\nversion: 1\nenv:\n  allow: [TOKEN]\n---\n```js\nimport {get} from "env"; export default (frontmatter) => get("TOKEN");\n```\n'
    });
    const stderr = createSink();
    expect(await runCli(["script.md"], { cwd: "/repo", stdout: createSink(), stderr })).toBe(1);
    expect(stderr.output()).toContain("Unknown module");
  });

  it("validates the environment config before running script effects", async () => {
    await seedFiles(core, {
      "/repo/script.ajs": 'import {effect} from "host"; effect();',
      "/repo/env.json": '{"allow":"*"}'
    });
    const effect = vi.fn();
    const stderr = createSink();
    expect(
      await runCli(["--env-config", "env.json", "script.ajs"], {
        cwd: "/repo",
        stdout: createSink(),
        stderr,
        modulesFor: () => ({ host: { effect } })
      })
    ).toBe(1);
    expect(stderr.output()).toContain("allow list");
    expect(effect).not.toHaveBeenCalled();
  });

  it("registers only explicitly configured MCP servers", async () => {
    await seedFiles(core, {
      "/repo/script.ajs":
        'import {servers,server} from "mcp"; return [Object.keys(servers),server("docs")];',
      "/repo/mcp.json": JSON.stringify({ servers: { docs: { command: "never-start-this" } } })
    });
    const stdout = createSink();
    const stderr = createSink();
    expect(
      await runCli(["--mcp-config", "mcp.json", "script.ajs"], { cwd: "/repo", stdout, stderr })
    ).toBe(0);
    expect(JSON.parse(stdout.output()).returnValue).toEqual([["docs"], { name: "docs" }]);
    expect(stderr.output()).toBe("");
    expect(
      await runCli(["script.ajs"], { cwd: "/repo", stdout: createSink(), stderr: createSink() })
    ).toBe(1);
  });

  it("accepts the same MCP options through the CLI SDK", async () => {
    await seedFiles(core, {
      "/repo/script.ajs": 'import {servers} from "mcp"; return Object.keys(servers);'
    });
    const stdout = createSink();
    expect(
      await runCli(["script.ajs"], {
        cwd: "/repo",
        stdout,
        stderr: createSink(),
        mcp: { servers: { docs: { command: "never-start-this" } } }
      })
    ).toBe(0);
    expect(JSON.parse(stdout.output()).returnValue).toEqual(["docs"]);
  });

  beforeEach(async () => {
    core = await createFs();
    await mkdirFusePath(core, "/repo", { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prints help and exits zero for --help", async () => {
    const stdout = createSink();
    const stderr = createSink();

    const exitCode = await runCli(["--help"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(0);
    expect(stdout.output()).toContain(
      "Usage: poe-safe-js [options] <script.md|script.safejs|script.ajs>"
    );
    expect(stdout.output()).toContain("Compatibility alias: poe-safejs");
    expect(stdout.output()).toContain("--snapshot <path>");
    expect(stderr.output()).toBe("");
  });

  it("says in the help text that --fs is a real filesystem, unlike the bundled stubs", async () => {
    const stdout = createSink();

    const exitCode = await runCli(["--help"], { cwd: "/repo", stdout, stderr: createSink() });

    expect(exitCode).toBe(0);
    expect(stdout.output()).toContain("--fs ");
    expect(stdout.output()).toContain("--fs-root <path>");
    expect(stdout.output()).toMatch(/--fs .*real filesystem/);
  });

  it("exposes no fs module by default", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/data.txt", new TextEncoder().encode("secret"));
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode('import { readFile } from "fs";\nreturn await readFile("data.txt", "utf8");\n'));

    const exitCode = await runCli(["script.ajs"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(1);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Unknown module 'fs'");
  });

  it("registers a native fs module rooted at the script directory for --fs", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await mkdirFusePath(core, "/repo/harness", { recursive: true });
    await writeFuseFile(core, "/repo/harness/data.txt", new TextEncoder().encode("hello"));
    await writeFuseFile(core, "/repo/harness/script.ajs", new TextEncoder().encode('import { readFile } from "fs";\nreturn await readFile("data.txt", "utf8");\n'));

    const exitCode = await runCli(["--fs", "harness/script.ajs"], { adapter: core, cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(0);
    expect(stderr.output()).toBe("");
    expect(stdout.output()).toBe(`${JSON.stringify({ ok: true, returnValue: "hello" })}\n`);
  });

  // That the root *is* the script directory is pinned by the read above; this pins that the
  // confinement is enforced and that node's own EACCES reaches the script's catch.
  it("denies an --fs read escaping the root with a node-shaped EACCES", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await mkdirFusePath(core, "/repo/harness", { recursive: true });
    await writeFuseFile(core, "/repo/outside.txt", new TextEncoder().encode("secret"));
    await writeFuseFile(core, "/repo/harness/script.ajs", new TextEncoder().encode([
        'import { readFile } from "fs";',
        "const read = async () => {",
        "  try {",
        '    return await readFile("../outside.txt", "utf8");',
        "  } catch (error) {",
        "    return error.code;",
        "  }",
        "};",
        "return await read();"
      ].join("\n")));

    const exitCode = await runCli(["--fs", "harness/script.ajs"], { adapter: core, cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(0);
    expect(stdout.output()).toBe(`${JSON.stringify({ ok: true, returnValue: "EACCES" })}\n`);
  });

  it("roots --fs at --fs-root resolved against the cwd", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await mkdirFusePath(core, "/repo/harness", { recursive: true });
    await writeFuseFile(core, "/repo/outside.txt", new TextEncoder().encode("reachable"));
    await writeFuseFile(core, "/repo/harness/script.ajs", new TextEncoder().encode('import { readFile } from "fs";\nreturn await readFile("outside.txt", "utf8");\n'));

    const exitCode = await runCli(["--fs", "--fs-root", ".", "harness/script.ajs"], {
      adapter: core,
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).toBe(0);
    expect(stderr.output()).toBe("");
    expect(stdout.output()).toBe(`${JSON.stringify({ ok: true, returnValue: "reachable" })}\n`);
  });

  it("rejects --fs-root without --fs and names the fix", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode("return 1;"));

    const exitCode = await runCli(["--fs-root", "/repo", "script.ajs"], {
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).not.toBe(0);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("--fs-root requires --fs");
  });

  it("rejects a blank --fs-root rather than silently widening the root", async () => {
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode("return 1;"));

    const exitCode = await runCli(["--fs", "--fs-root", "", "script.ajs"], {
      cwd: "/repo",
      stdout: createSink(),
      stderr
    });

    expect(exitCode).not.toBe(0);
    expect(stderr.output()).toContain("Missing value for --fs-root");
  });

  it("prints usage to stderr and exits non-zero when no path is provided", async () => {
    const stdout = createSink();
    const stderr = createSink();

    const exitCode = await runCli([], { cwd: "/repo", stdout, stderr });

    expect(exitCode).not.toBe(0);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain(
      "Usage: poe-safe-js [options] <script.md|script.safejs|script.ajs>"
    );
  });

  it("reports a controlled error when the default cwd cannot be resolved", async () => {
    const stdout = createSink();
    const stderr = createSink();
    const cwd = vi.spyOn(process, "cwd").mockImplementation(() => {
      throw Object.assign(new Error("uv_cwd"), { code: "ENOENT" });
    });

    try {
      const exitCode = await runCli(["script.md"], { stdout, stderr });

      expect(exitCode).toBe(1);
      expect(stdout.output()).toBe("");
      expect(stderr.output()).toContain("Unable to resolve current working directory: uv_cwd");
    } finally {
      cwd.mockRestore();
    }
  });

  it("rejects unknown flags with the flag named", async () => {
    const stdout = createSink();
    const stderr = createSink();

    const exitCode = await runCli(["--bogus", "script.md"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).not.toBe(0);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Unknown flag: --bogus");
  });

  it("reports file not found with the requested path", async () => {
    const stdout = createSink();
    const stderr = createSink();

    const exitCode = await runCli(["missing.md"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).not.toBe(0);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("File not found: missing.md");
  });

  it("does not treat inherited stat error codes as missing harness files", async () => {
    const stdout = createSink();
    const stderr = createSink();

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      const exitCode = await runCli(["script.md"], {
        cwd: "/repo",
        adapter: { ...core, lookup: async () => { throw new Error("stat denied"); } },
        stdout,
        stderr
      });

      expect(exitCode).not.toBe(0);
      expect(stdout.output()).toBe("");
      expect(stderr.output()).toContain("stat denied");
      expect(stderr.output()).not.toContain("File not found");
    });
  });

  it("reports a clear error when the path is a directory", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await mkdirFusePath(core, "/repo/directory.md");

    const exitCode = await runCli(["directory.md"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).not.toBe(0);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Harness path must point to a file: directory.md");
  });

  it("writes a snapshot at the requested path when the run completes", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.md", new TextEncoder().encode(["```js", 'console.log("done");', "return 7;", "```"].join("\n")));

    const exitCode = await runCli(["--snapshot", "snapshots/run.json", "script.md"], {
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).toBe(0);
    expect(stderr.output()).toBe("");
    expect(stdout.output()).toContain("done\n");
    expect(
      JSON.parse(await readText(core, "/repo/snapshots/run.json") as string)
    ).toMatchObject({
      sourceHash: expect.any(String)
    });
  });

  it.each([
    'effect(); throw new Error("failed");',
    'export default function () { effect(); throw new Error("failed"); }',
    'export default async function () { await effect(); throw new Error("failed"); }'
  ])("replaces stale snapshots after a failed run: %s", async (body) => {
    const effect = vi.fn(() => "done");
    const options = {
      cwd: "/repo",
      stdout: createSink(),
      stderr: createSink(),
      modulesFor: () => ({ test: { effect } })
    };
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode("return 1;"));
    expect(await runCli(["--snapshot", "state.json", "script.ajs"], options)).toBe(0);
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode(`import {effect} from "test"; ${body}`));
    expect(await runCli(["--snapshot", "state.json", "script.ajs"], options)).toBe(1);
    const stderr = createSink();
    expect(await runCli(["--restore", "state.json", "script.ajs"], { ...options, stderr })).toBe(1);
    expect(stderr.output()).toContain("failed");
    expect(stderr.output()).not.toContain("source changed");
    expect(effect).toHaveBeenCalledOnce();
  });

  it("writes a recoverable snapshot when cleanup fails after the script completes", async () => {
    let effects = 0;
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode('import {effect} from "test"; effect(); return 1;'));
    const options = {
      cwd: "/repo",
      stdout: createSink(),
      stderr: createSink(),
      modulesFor: () => ({
        test: {
          effect() {
            effects += 1;
            runResources.getStore()!.add(async () => {
              throw new Error("close failed");
            });
          }
        }
      })
    };
    expect(await runCli(["--snapshot", "state.json", "script.ajs"], options)).toBe(1);
    expect(options.stderr.output()).toContain("resource cleanup failed");
    expect(await runCli(["--restore", "state.json", "script.ajs"], options)).toBe(0);
    expect(effects).toBe(1);
  });

  it("restores from a snapshot and fails clearly when restore is invalid", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.md", new TextEncoder().encode(["```js", "return Math.random();", "```"].join("\n")));

    const firstExitCode = await runCli(["--snapshot", "snapshots/run.json", "script.md"], {
      cwd: "/repo",
      stdout,
      stderr
    });
    const restoredExitCode = await runCli(["--restore", "snapshots/run.json", "script.md"], {
      cwd: "/repo",
      stdout: createSink(),
      stderr: createSink()
    });

    await writeFuseFile(core, "/repo/snapshots/bad.json", new TextEncoder().encode(JSON.stringify({ version: 1, sourceHash: "not-the-current-source" })));
    const badStderr = createSink();
    const badExitCode = await runCli(["--restore", "snapshots/bad.json", "script.md"], {
      cwd: "/repo",
      stdout: createSink(),
      stderr: badStderr
    });

    expect(firstExitCode).toBe(0);
    expect(restoredExitCode).toBe(0);
    expect(badExitCode).not.toBe(0);
    expect(badStderr.output()).toContain("source changed since snapshot was taken");
  });

  it("rejects a truncated restore snapshot from memfs", async () => {
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode("return 1;"));
    await mkdirFusePath(core, "/repo/snapshots", { recursive: true });
    await writeFuseFile(core, "/repo/snapshots/truncated.json", new TextEncoder().encode('{"version":1,"sourceHash":'));
    const stderr = createSink();

    const exitCode = await runCli(["--restore", "snapshots/truncated.json", "script.ajs"], {
      cwd: "/repo",
      stdout: createSink(),
      stderr
    });

    expect(exitCode).not.toBe(0);
    expect(stderr.output()).toContain("Failed to parse snapshot at snapshots/truncated.json");
  });

  it("does not treat inherited snapshot read error codes as missing restore files", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.md", new TextEncoder().encode(["```js", "return 1;", "```"].join("\n")));

    await mkdirFusePath(core, "/repo/snapshots", { recursive: true });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      const exitCode = await runCli(["--restore", "snapshots/run.json", "script.md"], {
        cwd: "/repo",
        adapter: {
          ...core,
          lookup: async (parent, name, options) => {
            if (new TextDecoder().decode(name) === "run.json") throw new Error("snapshot read denied");
            return core.lookup(parent, name, options);
          }
        },
        stdout,
        stderr
      });

      expect(exitCode).not.toBe(0);
      expect(stdout.output()).toBe("");
      expect(stderr.output()).toContain("snapshot read denied");
      expect(stderr.output()).not.toContain("Snapshot not found");
    });
  });

  it.each([{ flags: [] }, { flags: ["--max-steps", "1000000"] }])("leaves omitted regex budgets unlimited with %j", async ({ flags }) => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode('return new RegExp("a".repeat(5000)).source.length + Number(/a+/.test("a".repeat(3000)));'));
    const status = await runCli([...flags, "script.ajs"], { cwd: "/repo", stdout, stderr });
    expect(stderr.output()).toBe("");
    expect(status).toBe(0);
  });

  it("enforces --max-steps and exits with the budget message when exceeded", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode(["const loop = (value) => loop(value + 1);", "return loop(0);"].join("\n")));

    const exitCode = await runCli(["--max-steps", "20", "script.ajs"], {
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).toBe(3);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Budget exceeded: steps");
  });

  it("enforces --data-size and exits with the budget message when exceeded", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode('const values = ["aa", "bb", "cc", "dd", "ee", "ff"]; return values;'));

    const exitCode = await runCli(["--data-size", "12", "script.ajs"], {
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).toBe(3);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Budget exceeded: dataSize");
  });

  it("preserves injected __proto__ modules for raw scripts", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode('import { value } from "__proto__";\nreturn value;\n'));

    const exitCode = await runCli(["script.ajs"], {
      cwd: "/repo",
      modulesFor: () => Object.fromEntries([["__proto__", { value: "preserved" }]]) as never,
      stdout,
      stderr
    });

    expect(exitCode).toBe(0);
    expect(stdout.output()).toBe(`${JSON.stringify({ ok: true, returnValue: "preserved" })}\n`);
    expect(stderr.output()).toBe("");
  });

  it("does not expose the harness module to .safejs files", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.safejs", new TextEncoder().encode('import { meta } from "harness";\nreturn meta.filepath;\n'));

    const exitCode = await runCli(["script.safejs"], {
      cwd: "/repo",
      stdout,
      stderr
    });

    expect(exitCode).toBe(1);
    expect(stdout.output()).toBe("");
    expect(stderr.output()).toContain("Unknown module 'harness'");
  });

  it("handles SIGINT with graceful shutdown, finally blocks, and a non-zero exit", async () => {
    const stdout = createSink();
    const stderr = createSink();
    const process = new EventEmitter() as EventEmitter & Pick<NodeJS.Process, "on" | "off">;
    const wait = createDeferred<void>();
    const entered = createDeferred<void>();

    await writeFuseFile(core, "/repo/script.md", new TextEncoder().encode([
        "```js",
        'import { wait } from "api";',
        "const main = async () => {",
        "try {",
        "  await wait();",
        "} finally {",
        '  return "cleanup";',
        "}",
        "};",
        "return await main();",
        "```"
      ].join("\n")));

    const result = runCli(["--snapshot", "snapshots/signal.json", "script.md"], {
      cwd: "/repo",
      modulesFor: () => ({
        api: {
          wait: createSandboxClosure({
            async: true,
            call: () => {
              entered.resolve();
              return createSandboxPromise(wait.promise.then(() => undefined));
            },
            name: "wait"
          })
        }
      }),
      process,
      stdout,
      stderr
    });

    await entered.promise;
    process.emit("SIGINT");
    const exitCode = await result;

    expect(exitCode).toBe(130);
    expect(stdout.output()).toBe(`${JSON.stringify({ ok: true, returnValue: "cleanup" })}\n`);
    expect(stderr.output()).toContain("Interrupted by SIGINT");
    expect(
      JSON.parse(await readText(core, "/repo/snapshots/signal.json") as string)
    ).toMatchObject({
      sourceHash: expect.any(String)
    });
  });

  it("routes console.log to stdout and console.error plus runtime errors to stderr", async () => {
    const stdout = createSink();
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.md", new TextEncoder().encode([
        "```js",
        'console.log("hello", 3);',
        'console.log("%s%s", "a", "b");',
        'console.error("bad");',
        'throw Error("boom");',
        "```"
      ].join("\n")));

    const exitCode = await runCli(["script.md"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(1);
    expect(stdout.output()).toContain("hello 3\n");
    expect(stdout.output()).toContain("ab\n");
    expect(stderr.output()).toContain("bad\n");
    expect(stderr.output()).toContain("boom");
  });

  it("treats stdout EPIPE as a clean early exit", async () => {
    const stdout = createBrokenPipeSink({ failAfterWrites: 1 });
    const stderr = createSink();
    await writeFuseFile(core, "/repo/script.ajs", new TextEncoder().encode(['console.log("one");', 'console.log("two");', 'console.log("three");'].join("\n")));

    const exitCode = await runCli(["script.ajs"], { cwd: "/repo", stdout, stderr });

    expect(exitCode).toBe(0);
    expect(stdout.output()).toBe("one\n");
    expect(stderr.output()).toBe("");
  });

  it("maps parse, runtime, and budget failures to documented exit codes", async () => {
    await writeFuseFile(core, "/repo/parse.ajs", new TextEncoder().encode("const value = ;"));
    await writeFuseFile(core, "/repo/runtime.ajs", new TextEncoder().encode('throw Error("boom");'));
    await writeFuseFile(core, "/repo/budget.ajs", new TextEncoder().encode(["const loop = (value) => loop(value + 1);", "return loop(0);"].join("\n")));

    await expectRunExitCode(["parse.ajs"], 2);
    await expectRunExitCode(["runtime.ajs"], 1);
    await expectRunExitCode(["--max-steps", "20", "budget.ajs"], 3);
  });

  it("does not treat inherited error names as parse failures", async () => {
    await writeFuseFile(core, "/repo/runtime.ajs", new TextEncoder().encode("throw {};"));

    await withObjectPrototypeProperties({ name: "ParseError" }, async () => {
      await expectRunExitCode(["runtime.ajs"], 1);
    });
  });
});

async function expectRunExitCode(argv: readonly string[], expectedExitCode: number): Promise<void> {
  const exitCode = await runCli(argv, {
    cwd: "/repo",
    stdout: createSink(),
    stderr: createSink()
  });

  expect(exitCode).toBe(expectedExitCode);
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });

  return {
    promise,
    resolve
  };
}
