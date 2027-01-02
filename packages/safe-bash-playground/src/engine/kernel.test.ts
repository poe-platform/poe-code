import { onTestFinished, afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { Worker as NodeWorker } from "node:worker_threads";
import { resolveObjectURL } from "node:buffer";
import { existsSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, resolve } from "node:path";
import { buildBrowserEngine, safeBashBrowserPlugin } from "./build-plugin.mjs";

vi.mock("esbuild", async importOriginal => {
  const actual = await importOriginal<typeof import("esbuild")>();
  return { ...actual, build: vi.fn(actual.build) };
});

describe("real safe-bash browser kernel", () => {
  let kernel: typeof import("./index.js");
  let inputs: string[];
  let engine: { bash: string; filesystem: string };
  const activeWorkers = new Set<{ terminate(): void }>();

  beforeAll(async () => {
    vi.stubGlobal(
      "Worker",
      class extends EventTarget {
        onmessage?: (event: MessageEvent) => void;
        onerror?: (event: Event & { message: string }) => void;
        private terminated = false;
        private worker: Promise<NodeWorker>;

        constructor(url: string) {
          super();
          const source = resolveObjectURL(url);
          if (!source) throw new Error("Expected an in-memory worker bundle");
          activeWorkers.add(this);
          this.worker = source.text().then((code) => {
            const worker = new NodeWorker(
              `
            const navigator = { language: 'en-US' };
            const process = undefined;
            globalThis.self = globalThis;
            globalThis.location = { href: 'https://playground.test/worker.js' };
            globalThis.WorkerGlobalScope = class {};
            const { parentPort } = require('node:worker_threads');
            globalThis.addEventListener = (event, handler) => parentPort.on(event, data => handler({ data }));
            globalThis.postMessage = (value, transfer) => parentPort.postMessage(value, transfer);
            parentPort.on('message', data => globalThis.onmessage?.({ data }));
            globalThis.close = () => parentPort.close();
            ${code}
          `,
              { eval: true }
            );
            worker.on("message", (data) => {
              const event = new MessageEvent("message", { data });
              this.dispatchEvent(event);
              this.onmessage?.(event);
            });
            worker.on("error", (error) => {
              const event = Object.assign(new Event("error"), { message: error.message });
              this.dispatchEvent(event);
              this.onerror?.(event);
            });
            if (this.terminated) void worker.terminate();
            worker.unref();
            return worker;
          });
        }

        postMessage(value: unknown, transfer: ArrayBuffer[] = []) {
          void this.worker.then((worker) => {
            if (!this.terminated) worker.postMessage(value, transfer);
          });
        }

        terminate() {
          this.terminated = true;
          activeWorkers.delete(this);
          void this.worker.then((worker) => worker.terminate());
        }
      }
    );
    const built = await buildBrowserEngine({ define: { "import.meta.url": JSON.stringify("https://playground.test/assets/safe-bash-kernel.js") } });
    engine = built;
    inputs = built.inputs;
    vi.stubGlobal("fetch", async (url: URL) => {
      const filename = new URL(url).pathname;
      const asset = built.outputFiles.find(file => filename === `/assets/${file.path.split("/assets/").at(-1)}`);
      return new Response(asset?.contents, { status: asset ? 200 : 404 });
    });
    kernel = await import(
      /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`const navigator = { language: "en-US" };\n${built.code}\n//# sourceURL=safe-bash-browser-kernel.mjs`).toString("base64")}`
    );
  });
  afterAll(() => vi.unstubAllGlobals());
  afterEach(() => expect(activeWorkers.size).toBe(0));

  async function fixture() {
    const fs = kernel.createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await kernel.mkdirFusePath(fs, "/home");
    const shell = new kernel.Shell({ fs: fs, cwd: "/home", limits: kernel.browserLimits }).use(
      kernel.browserCommands()
    );
    return { fs, shell };
  }

  it("builds the installed engine without sibling workspace inputs", () => {
    expect(engine.bash).toBe(resolve(dirname(findPackageJSON("@poe-platform/safe-bash", import.meta.url)!), "dist"));
    expect(engine.filesystem).toBe(resolve(dirname(findPackageJSON("@poe-platform/safe-fs", resolve(engine.bash, "index.js"))!), "dist/core.js"));
    expect(inputs.some(input => input.includes("safe-bash-engine"))).toBe(false);
    expect(inputs.filter(input => ["packages/safe-bash/", "packages/safe-fs/", "packages/safe-bash-contracts/"]
      .some(workspace => input.startsWith(workspace)))).toEqual([]);
    expect(inputs.some(input => input.split("/").includes("node_modules") && input.endsWith("/safe-bash-contracts/dist/command.js"))).toBe(true);
  });

  it("renders Falstad circuits through the default browser command set", async () => {
    const { shell } = await fixture();
    onTestFinished(() => shell.dispose());
    expect(kernel.supportedCommands).toContain("falstad");
    const result = await shell.exec("printf 'R 0 0 -32 0 0 0 40 5 0\\nr 0 0 100 0 0 1000\\ng 100 0 100 16 0\\n' | falstad");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('<svg');
    expect(result.stdout).toContain('1 kΩ');
  });

  it("runs a Falstad script with shared host contracts and filesystem output", async () => {
    const { fs, shell } = await fixture();
    onTestFinished(() => shell.dispose());
    await kernel.writeFuseFile(fs, "/home/circuit.falstad", new TextEncoder().encode(
      "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nr 100 0 100 80 0 1000\ng 100 80 100 96 0"
    ));
    await kernel.writeFuseFile(fs, "/home/render.sh", new TextEncoder().encode(
      "falstad circuit.falstad --format json > state.json\n"
    ));
    expect(await shell.exec("sh render.sh")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const state = JSON.parse(new TextDecoder().decode(await kernel.readFuseFile(fs, "/home/state.json")));
    expect(state.elements[1].current).toBeCloseTo(.0025, 12);
  });

  it("preserves filesystem paths across the worker protocol", async () => {
    const fs = kernel.createMemoryFuseFileSystem();
    const host = kernel.createFilesystemHost(fs);
    onTestFinished(async () => { await host.close(); await fs.destroy(); });
    const client = kernel.createFilesystemClient(host.data, async (method, args, signal, receive) => {
      receive(structuredClone(await host.invoke(method, structuredClone(args), signal)));
    });
    const path = await client.getpath!(client.root);
    expect(new TextDecoder().decode(path.bytes())).toBe("/");
  });

  it("evaluates predicates beyond the former nesting limit in the browser engine", async () => {
    const { shell } = await fixture();
    try {
      const source = `test ${"\\( ".repeat(257)}value ${"\\) ".repeat(257)}`;
      const result = await shell.exec(source);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
    } finally {
      await shell.dispose();
    }
  });

  it("executes actual shell scripts, pipelines, expansions, and virtual file changes", async () => {
    const { fs, shell } = await fixture();
    try {
      await kernel.writeFuseFile(fs,
        "/home/run.sh",
        new TextEncoder().encode(
          "for word in banana apple banana; do echo $word; done | sort | uniq > result.txt\ncat result.txt"
        )
      );
      const result = await shell.exec("sh run.sh");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("apple\nbanana\n");
      expect(new TextDecoder().decode(await kernel.readFuseFile(fs, "/home/result.txt"))).toBe(result.stdout);
      expect(
        (await shell.exec("mkdir docs; cd docs; printf '%s\\n' \"$(pwd)\"; echo $((2 + 3))")).stdout
      ).toBe("/home/docs\n5\n");
      expect((await shell.exec("printf 'a,b,c\\n' | cut -d, -f2")).stdout).toBe("b\n");
    } finally {
      await shell.dispose();
    }
  });

  it("keeps host processes, network access, and optional runtimes out of the bundle", async () => {
    const { shell } = await fixture();
    try {
      for (const command of ["curl", "node", "python", "safejs"]) {
        expect((await shell.exec(command)).exitCode).toBe(127);
      }
    } finally {
      await shell.dispose();
    }
    expect(
      inputs.some(
        (path) =>
          path.includes("nodelibs/browser/worker_threads") || path.includes("nodelibs/node/")
      )
    ).toBe(false);
    expect(inputs.some((path) => path.includes("/commands/network/"))).toBe(false);
    expect(inputs.some((path) => path.endsWith("/nodelibs/browser/vm.js") || path.endsWith("/nodelibs/browser/crypto.js"))).toBe(false);
    expect(inputs.some((path) => path.endsWith("/safe-bash/dist/shell/runtime.js"))).toBe(true);
  });

  it("runs the prompt's file reading, search, editing, heredoc, and script workflow", async () => {
    const { shell } = await fixture();
    try {
      const result = await shell.exec(
        "cat > note.txt <<'EOF'\napple\npear\nEOF\nsed -i 's/pear/plum/' note.txt\ngrep '^plum$' note.txt\nfind . -name note.txt\nsed -n '1p' note.txt\nhead -n 1 note.txt"
      );
      expect(result).toMatchObject({
        exitCode: 0,
        stdout: "plum\n./note.txt\napple\napple\n",
        stderr: ""
      });
      expect(await shell.exec("[[ hello =~ ^h.*o$ ]]")).toMatchObject({ exitCode: 0 });
      expect(await shell.exec("printf 'hello\\nbye\\n' | rg '^hello$'")).toMatchObject({
        exitCode: 0,
        stdout: "hello\n",
        stderr: ""
      });
    } finally {
      await shell.dispose();
    }
  });

  it.each([
    ["echo '{\"answer\":42}' | jq .answer", "42\n"],
    ["printf 'one two\\n' | awk '{print $2}'", "two\n"],
    [
      "printf hello | sha256sum",
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824  -\n"
    ],
    ["printf hello | gzip | gunzip", "hello"],
    ["printf hello | bzip2 -c | bzcat", "hello"],
    ["printf hello | xz -c | xzcat", "hello"],
    ["printf hello | zstd -c | zstdcat", "hello"],
    [
      "printf one | gzip > one.gz; printf two | gzip > two.gz; cat one.gz two.gz | gunzip",
      "onetwo"
    ],
    [
      "mkdir docs; echo saved > docs/note; tar -czf saved.tar.gz docs; rm docs/note; tar -xzf saved.tar.gz; cat docs/note",
      "saved\n"
    ],
    ["echo data > note; chmod 600 note; stat -c '%a' note", "600\n"],
    [
      "echo sample > note; cp note copy; diff note copy; printf 'b\\na\\n' | sort | uniq | nl -ba",
      "     1\ta\n     2\tb\n"
    ],
    ["printf hi | base64 | base64 -d", "hi"],
    ["printf 'one two\\n' | xargs printf '%s\\n'", "one\ntwo\n"],
    [
      "printf 'alpha\\nbeta\\n' | egrep '^alpha$'; printf 'a.b\\naxb\\n' | fgrep a.b",
      "alpha\na.b\n"
    ],
    ["expr abc : 'a\\(.*\\)'", "bc\n"],
    ["timeout 1 echo timely", "timely\n"],
    ['name=$(mktemp -p . sample.XXXXXX); test -f "$name" && echo created; rm "$name"', "created\n"],
    ["printf '<h1>Hello</h1>' | html-to-markdown", "# Hello\n"],
    [
      "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: patched.txt\n+patched\n*** End Patch\nPATCH\ncat patched.txt",
      "Success. Updated the following files:\nA patched.txt\npatched\n"
    ]
  ])("runs browser command pipeline %s", async (source, stdout) => {
    const { shell } = await fixture();
    try {
      expect(await shell.exec(source)).toMatchObject({ exitCode: 0, stdout, stderr: "" });
    } finally {
      await shell.dispose();
    }
  });

  it("rejects damaged compressed input instead of silently accepting it", async () => {
    const { fs, shell } = await fixture();
    try {
      expect((await shell.exec("printf hello | gzip > broken.gz")).exitCode).toBe(0);
      const bytes = await kernel.readFuseFile(fs, "/home/broken.gz");
      bytes[bytes.length - 8] ^= 1;
      await kernel.writeFuseFile(fs, "/home/broken.gz", bytes);
      const result = await shell.exec("gunzip -c broken.gz");
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("CRC");
    } finally {
      await shell.dispose();
    }
  });

  it("cancels worker-backed searches, releases workers, and keeps the shell usable", async () => {
    const { shell } = await fixture();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("cancelled search")), 30);
    try {
      await expect(
        shell.exec(`printf '${"a".repeat(2000)}' | grep -E '(a+)+b'`, { signal: controller.signal })
      ).rejects.toThrow("cancelled search");
      expect(await shell.exec("echo recovered")).toMatchObject({
        exitCode: 0,
        stdout: "recovered\n"
      });
    } finally {
      clearTimeout(timer);
      await shell.dispose();
    }
  });

  it("bounds infinite loops and output while allowing browser tasks to run", async () => {
    const { shell } = await fixture();
    try {
      await expect(
        shell.exec("while true; do :; done", {
          limits: { maxLoopIterations: 80, maxCommands: 200 }
        })
      ).rejects.toThrow("maxLoopIterations");
      let yielded = false;
      const activeController = new AbortController();
      const cancellation = new Error("browser task cancellation");
      const timer = setTimeout(() => {
        yielded = true;
        activeController.abort(cancellation);
      }, 0);
      try {
        await expect(
          shell.exec("while true; do :; done", {
            signal: activeController.signal,
            limits: { maxCommands: 2_000_000, maxLoopIterations: 1_000_000 }
          })
        ).rejects.toBe(cancellation);
        expect(yielded).toBe(true);
      } finally {
        clearTimeout(timer);
      }
      await expect(
        shell.exec("printf '%10000s' x", { limits: { maxOutputBytes: 128 } })
      ).rejects.toThrow();
      const controller = new AbortController();
      controller.abort(new Error("cancelled"));
      await expect(shell.exec("echo nope", { signal: controller.signal })).rejects.toThrow(
        "cancelled"
      );
    } finally {
      await shell.dispose();
    }
  });

  it("bounds oversized format allocations, recursion, and source before execution", async () => {
    const { shell } = await fixture();
    try {
      const oversized = await shell.exec("printf '%999999999999s' x");
      expect(oversized.exitCode).toBe(1);
      expect(oversized.stdout).toBe("");
      expect(oversized.stderr).toContain("format width or precision is too large");
      await expect(shell.exec("recurse(){ recurse; }; recurse")).rejects.toThrow(
        "maxSubstitutionDepth"
      );
      await expect(shell.exec(" ".repeat(16 * 1024 + 1))).rejects.toThrow("maxSourceBytes");
    } finally {
      await shell.dispose();
    }
  });

  it("observes cancellation scheduled while a loop is already executing", async () => {
    const { shell } = await fixture();
    const controller = new AbortController();
    const cancellation = new Error("active cancellation");
    const timer = setTimeout(() => controller.abort(cancellation), 15);
    try {
      await expect(
        shell.exec("while :; do :; done", {
          signal: controller.signal,
          limits: { maxCommands: 2_000_000, maxLoopIterations: 1_000_000 }
        })
      ).rejects.toBe(cancellation);
    } finally {
      clearTimeout(timer);
      await shell.dispose();
    }
  });

  it("registers browser adapter sources for live reload", async () => {
    // Watch registration needs build metadata, not another copy of the full kernel.
    const originalBuild = vi.mocked(build).getMockImplementation()!;
    onTestFinished(() => { vi.mocked(build).mockImplementation(originalBuild); });
    const text = "export { createAgentCommands };";
    const watchedInputs = inputs.filter(input => input.endsWith("/engine/platform.ts")
      || input.endsWith("/safe-fs/dist/core.js") || input.endsWith("/commands/regex-execution/worker.js")
      || input.endsWith("/engine/worker-context.mjs") || input.endsWith("/engine/workers.mjs"));
    vi.mocked(build).mockResolvedValue({
      errors: [], warnings: [],
      outputFiles: [{ path: resolve("assets/safe-bash-kernel.js"), text, contents: new TextEncoder().encode(text), hash: "watch-fixture" }],
      metafile: { inputs: Object.fromEntries(watchedInputs.map(input => [input, { bytes: 0, imports: [] }])), outputs: {} }
    });
    const plugin = safeBashBrowserPlugin();
    const watched: string[] = [];
    let serve: (request: { url: string }, response: { setHeader(name: string, value: string): void; end(bytes: Uint8Array): void }, next: (error?: unknown) => void) => Promise<void>;
    plugin.configureServer({
      middlewares: { use: (handler: typeof serve) => { serve = handler; } },
      watcher: { add: (path: string) => watched.push(path) }
    });
    let entry = "";
    await serve!({ url: "/@safe-bash/safe-bash-kernel.js" }, {
      setHeader() {}, end: bytes => { entry = new TextDecoder().decode(bytes); }
    }, error => { throw error ?? new Error("Missing development kernel"); });
    expect(entry).toContain("createAgentCommands");
    expect(plugin.resolveId("virtual:safe-bash-kernel")).toEqual({ id: "/@safe-bash/safe-bash-kernel.js", external: true });
    expect(watched.some((path) => path.endsWith("/engine/platform.ts"))).toBe(true);
    expect(watched.some((path) => path.endsWith("/safe-fs/dist/core.js"))).toBe(true);
    expect(watched.some((path) => path.endsWith("/safe-bash/dist/commands/regex-execution/worker.js"))).toBe(true);
    expect(watched.some((path) => path.endsWith("/engine/worker-context.mjs"))).toBe(true);
    expect(watched.some((path) => path.endsWith("/engine/workers.mjs"))).toBe(true);
    expect(watched.every((path) => existsSync(path))).toBe(true);
    const assets: { fileName: string; source: string }[] = [];
    await plugin.generateBundle.call({
      emitFile: (asset: { fileName: string; source: string }) => assets.push(asset)
    });
    expect(assets.map((asset) => asset.fileName)).toEqual([
      "safe-bash-engine.LICENSE.txt",
      "browser-platform.LICENSE.txt",
      "browser-hashes.LICENSE.txt"
    ]);
    expect(assets[1]!.source).toContain("Apache License");
    expect(assets[2]!.source).toContain("MIT");
  });

  it.each([false, true])("preserves native session callbacks with a root observer: %s", async (observeRoot) => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const roots: unknown[] = [];
    const sessions: unknown[] = [];
    const results: unknown[] = [];
    let callbackFinished = false;
    try {
      const result = await shell.exec("cd sub; saved=value; exit 7", {
        ...(observeRoot ? { onRootState: (state: unknown) => roots.push(state) } : {}),
        onState: async (state, executionResult) => {
          sessions.push(state);
          results.push(executionResult);
          await Promise.resolve();
          callbackFinished = true;
        }
      });
      expect(result.exitCode).toBe(7);
      expect(result.state).toMatchObject({ cwd: "/home/sub", status: 7, variables: { saved: "value" } });
      expect(sessions).toEqual([result.state]);
      expect(results).toEqual([result]);
      expect(callbackFinished).toBe(true);
      expect(roots).toEqual(observeRoot ? [{ cwd: "/home/sub" }] : []);
    } finally {
      await shell.dispose();
    }
  });

  it.each([
    { name: "synchronous builtin", source: ":" },
    { name: "asynchronous cd", source: "cd /" },
    { name: "EXIT trap", source: "trap 'cd /' EXIT; cd /home/sub" },
    { name: "early exit", source: "cd /home/sub; exit 7" },
    { name: "uncached source", source: `${" ".repeat(16385)}cd /` }
  ])("observes current callbacks across fresh and warmed execution: $name", async ({ source }) => {
    const fs = kernel.createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await kernel.mkdirFusePath(fs, "/home/sub", { recursive: true });
    const shell = new kernel.Shell({ fs: fs, cwd: "/home" });
    const earlier: unknown[] = [];
    try {
      const freshRoots: unknown[] = [], freshPaths: string[] = [];
      const fresh = await shell.exec(source, {
        onRootState: (state) => freshRoots.push(state), onCwd: (cwd) => freshPaths.push(cwd)
      });
      await shell.exec("", {
        onRootState: (state) => earlier.push(state), onCwd: (cwd) => earlier.push(cwd)
      });
      const roots: unknown[] = [], paths: string[] = [];
      const warmed = await shell.exec(source, {
        onRootState: (state) => roots.push(state), onCwd: (cwd) => paths.push(cwd)
      });
      expect(warmed).toMatchObject({ exitCode: fresh.exitCode, stdout: fresh.stdout, stderr: fresh.stderr });
      expect(roots).toEqual(freshRoots);
      expect(roots).toHaveLength(1);
      expect(Object.isFrozen(roots[0])).toBe(true);
      expect(paths).toEqual(freshPaths);
      expect(earlier).toEqual([{ cwd: "/home" }]);
      await shell.exec("", { onCwd: (cwd) => earlier.push(cwd) });
      await shell.exec("cd /");
      expect(earlier).toEqual([{ cwd: "/home" }]);
    } finally {
      await shell.dispose();
    }
  });

  it("reports final root state after EXIT traps and awaited native callbacks", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const events: unknown[] = [];
    try {
      const result = await shell.exec("trap 'cd /' EXIT; cd sub", {
        onCwd: (cwd) => events.push(cwd),
        onRootState: (state) => events.push(state),
        onState: async () => { await Promise.resolve(); events.push("native"); },
        hooks: { afterExec: async () => { await Promise.resolve(); events.push("hook"); } }
      });
      expect(result.exitCode).toBe(0);
      expect(result.state?.cwd).toBe("/");
      expect(events).toEqual(["/home/sub", "/", "native", "hook", { cwd: "/" }]);
    } finally {
      await shell.dispose();
    }
  });

  it.each(["onCwd", "onRootState"] as const)("observes warmed calls with only %s", async (observer) => {
    const fs = kernel.createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await kernel.mkdirFusePath(fs, "/home");
    const shell = new kernel.Shell({ fs: fs, cwd: "/home" });
    const events: unknown[] = [];
    try {
      await shell.exec("");
      const result = await shell.exec("cd /", { [observer]: (value: unknown) => events.push(value) });
      expect(result.exitCode).toBe(0);
      expect(events).toEqual(observer === "onCwd" ? ["/"] : [{ cwd: "/" }]);
    } finally {
      await shell.dispose();
    }
  });

  it("observes cwd after restoring a session with tracked arrays", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const roots: unknown[] = [], sessions: unknown[] = [], paths: string[] = [];
    try {
      const saved = await shell.exec("declare -a values=(one two); cd sub", {
        onState: (state) => { sessions.push(state); }
      });
      expect(saved.exitCode).toBe(0);
      expect(saved.state).toBeDefined();
      const result = await shell.exec('cd /; printf "%s" "${values[1]}"', {
        state: saved.state,
        onRootState: (state) => roots.push(state),
        onCwd: (cwd) => paths.push(cwd),
        onState: (state) => { sessions.push(state); }
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("two");
      expect(paths).toEqual(["/home/sub", "/"]);
      expect(roots).toEqual([{ cwd: "/" }]);
      expect(sessions).toEqual([saved.state, result.state]);
    } finally {
      await shell.dispose();
    }
  });

  it("reports the final root cwd exactly once when exit skips later commands", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const states: Readonly<{ cwd: string }>[] = [];
    try {
      const result = await shell.exec("cd sub; exit 7; cd /", {
        onRootState: (state) => states.push(state)
      });
      expect(result.exitCode).toBe(7);
      expect(states).toEqual([{ cwd: "/home/sub" }]);
      expect(Object.isFrozen(states[0])).toBe(true);
    } finally {
      await shell.dispose();
    }
  });

  it("does not report child shell, subshell, or pipeline cwd as root state", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const states: Readonly<{ cwd: string }>[] = [];
    try {
      const result = await shell.exec("cd sub; (cd /); sh -c 'cd /'; cd / | cat", {
        onRootState: (state) => states.push(state)
      });
      expect(result.exitCode).toBe(0);
      expect(states).toEqual([{ cwd: "/home/sub" }]);
    } finally {
      await shell.dispose();
    }
  });

  it("reports root state before a budget failure settles", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const states: Readonly<{ cwd: string }>[] = [];
    try {
      await expect(
        shell.exec("cd sub; while :; do :; done", {
          limits: { maxLoopIterations: 2 },
          onRootState: (state) => states.push(state)
        })
      ).rejects.toThrow("maxLoopIterations");
      expect(states).toEqual([{ cwd: "/home/sub" }]);
    } finally {
      await shell.dispose();
    }
  });

  it("keeps root cwd on errexit and scheduled cancellation", async () => {
    const { fs, shell } = await fixture();
    await kernel.mkdirFusePath(fs, "/home/sub");
    const states: Readonly<{ cwd: string }>[] = [];
    try {
      expect(
        (
          await shell.exec("cd sub; set -e; false; cd /", {
            onRootState: (state) => states.push(state)
          })
        ).exitCode
      ).toBe(1);
      const controller = new AbortController();
      const cancellation = new Error("stop root");
      const timer = setTimeout(() => controller.abort(cancellation), 15);
      try {
        await expect(
          shell.exec("cd sub; while :; do :; done", {
            signal: controller.signal,
            limits: { maxCommands: 2_000_000, maxLoopIterations: 1_000_000 },
            onRootState: (state) => states.push(state)
          })
        ).rejects.toBe(cancellation);
      } finally {
        clearTimeout(timer);
      }
      expect(states).toEqual([{ cwd: "/home/sub" }, { cwd: "/home/sub" }]);
    } finally {
      await shell.dispose();
    }
  });

  it("keeps command buffers unlimited while enforcing execution output budgets", async () => {
    const { fs, shell } = await fixture();
    const limit = 2 * 1024 * 1024;
    const bytes = new Uint8Array(limit).fill(120);
    bytes[limit - 1] = 10;
    try {
      await kernel.writeFuseFile(fs, "/home/boundary.txt", bytes);
      await expect(shell.exec("sort -o budgeted.txt boundary.txt"))
        .rejects.toMatchObject({ limit: "maxOutputBytes" });
      const limits = { maxOutputBytes: limit + 2 };
      const boundary = await shell.exec("sort -o sorted.txt boundary.txt", { limits });
      expect(boundary).toMatchObject({ exitCode: 0, stderr: "" });
      expect((await kernel.statFusePath(fs, "/home/sorted.txt")).size).toBe(BigInt(limit));
      await kernel.writeFuseFile(fs, "/home/oversized.txt", new Uint8Array(limit + 1).fill(120));
      const oversized = await shell.exec("sort -o overflow.txt oversized.txt", { limits });
      expect(oversized.exitCode).toBe(0);
      expect(oversized.stderr).toBe("");
      expect((await kernel.statFusePath(fs, "/home/overflow.txt")).size).toBe(BigInt(limit + 2));
    } finally {
      await shell.dispose();
    }
  });

  it("registers the full agent command bundle in the browser", () => {
    const expected = [
      "falstad", "true", "false", "echo", "pwd", "basename", "dirname", "printf", "mkdir", "touch",
      "cp", "mv", "rm", "rmdir", "ln", "readlink", "realpath", "ls", "cat", "head", "tail",
      "wc", "tee", "tr", "sort", "uniq", "cut", "grep", "test", "[", "env", "xargs", "find", "cmp", "fmt", "shuf", "numfmt",
      "sed", "awk", "jq", "rg", "base64", "base32", "xxd", "od", "sha512sum", "sha384sum", "sha256sum", "sha224sum", "sha1sum",
      "md5sum", "cksum", "sum", "gzip", "gunzip", "zcat", "bzip2", "bunzip2", "bzcat", "xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat", "zstd", "unzstd", "zstdcat", "diff", "patch", "chmod", "stat", "mktemp", "truncate", "install", "tar", "zip", "unzip",
      "paste", "comm", "join", "tac", "expand", "fold", "strings",
      "basenc", "col", "colrm", "stdbuf", "trash", "trash-list", "trash-put", "trash-restore",
      "zcmp", "zdiff", "zegrep", "zfgrep", "zgrep", "zless", "zmore",
      "seq", "nl", "rev", "unexpand", "split",
      "date", "sleep", "printenv", "tree", "file", "egrep", "fgrep", "rgrep", "column", "html-to-markdown", "du", "expr", "which", "timeout", "apply_patch", "xq", "xmllint", "csplit", "pr", "tsort", "factor", "getopt", "hexdump", "hd", "iconv", "dos2unix", "unix2dos", "mdq", "xan", "bc", "sponge", "openssl", "ssh", "ssh-keygen", "gpg", "fd", "less", "more", "id", "whoami", "uname", "hostname", "nproc", "yes", "dd", "envsubst", "cal", "ncal", "pathchk", "getconf", "locale", "df", "yq", "htmlq", "diff3", "exiftool", "unrtf", "mmdc", "op", "ffmpeg", "ffprobe", "soffice", "libreoffice", "pandoc", "ssconvert", "pdfinfo", "pdfunite", "pdfseparate", "pdffonts", "pdfdetach", "pdftotext", "pdftohtml", "pdfimages", "pdftoppm", "pdftocairo", "pdftk", "qpdf", "sips", "magick", "convert", "mogrify", "composite", "montage", "identify", "compare", "wkhtmltopdf", "csvclean", "csvcut", "csvformat", "csvgrep", "csvjoin", "csvjson", "csvlook", "csvpy", "csvsort", "csvsql", "csvstack", "csvstat", "in2csv", "sql2csv", "gh",
    ].sort();
    expect(expected).toHaveLength(206);
    expect(new Set(expected).size).toBe(206);
    expect(kernel.supportedCommands).toEqual(expected);
  });
});
