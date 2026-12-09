import { Shell, agentCommands } from "@poe-platform/safe-bash";
import { nodeCommands } from "@poe-platform/safe-bash/commands/node";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, statFusePath } from "@poe-platform/safe-fs/core";
import { run, Budget, makeFsModule, declareHostOperation } from "@poe-platform/safe-js/workerd";

const runtime = { run, makeFsModule, declareHostOperation, createBudget: options => new Budget(options) };
const bytes = text => new TextEncoder().encode(text);
const text = value => new TextDecoder().decode(value);
const quote = source => "'" + source.replaceAll("'", "'\\''") + "'";
const command = source => "node -e " + quote(source);
function check(condition, message) { if (!condition) throw new Error(message); }
function environment(limits = {}, fs = createMemoryFuseFileSystem()) {
  const errors = [];
  const shell = new Shell({ fs, onInternalError: error => errors.push(error) }).use(nodeCommands({ runtime, limits }));
  return { shell, fs, errors };
}
async function success(shell, source, stdout = "") {
  const result = await shell.exec(command(source));
  check(result.exitCode === 0 && result.stdout === stdout && result.stderr === "", JSON.stringify(result));
}

export default {
  async test() {
    const results = [];
    const ordinary = environment();
    try {
      await writeFuseFile(ordinary.fs, "/input", bytes("virtual"));
      await success(ordinary.shell, 'const fs = require("node:fs/promises"); const value = await fs.readFile("/input", "utf8"); await fs.writeFile("/output", value + ":written"); console.log(await fs.readFile("/output", "utf8"));', "virtual:written\n");
      check(text(await readFuseFile(ordinary.fs, "/output")) === "virtual:written", "VFS write missing");
      await success(ordinary.shell, 'console.log(await require("fs").promises.readFile("/input", "utf8"))', "virtual\n");
      check((await ordinary.shell.exec(command('require("node:inspector")'))).exitCode === 1, "unsupported native module unexpectedly admitted");
      await success(ordinary.shell, "1");
      results.push("public VFS read/write and native-module refusal");
    } finally { await ordinary.shell.dispose(); }

    for (const specimen of [
      { resource: "maxSourceBytes", limits: { maxSourceBytes: 2 }, source: 'console.log("long source")' },
      { resource: "maxOutputBytes", limits: { maxOutputBytes: 2 }, source: 'console.log("long output")' },
      { resource: "maxSteps", limits: { maxSteps: 100 }, source: "while (true) {}", budget: "steps" },
      { resource: "maxCallDepth", limits: { maxCallDepth: 8 }, source: "function recurse() { return recurse(); } recurse();", budget: "callDepth" },
      { resource: "stringLength", limits: { stringLength: 128 }, source: 'const value = "x".repeat(129);', budget: "stringLength" },
      { resource: "arrayLength", limits: { arrayLength: 128 }, source: "const value = new Array(129);", budget: "arrayLength" },
      { resource: "dataSize", limits: { dataSize: 65536 }, source: 'const value = "x".repeat(70000);', budget: "dataSize" },
    ]) {
      const { shell, errors } = environment(specimen.limits);
      try {
        const result = await shell.exec(command(specimen.source));
        check(result.exitCode === 124, `${specimen.resource}: ${JSON.stringify(result)}`);
        if (specimen.budget) check(errors.some(error => error?.code === "budgetExceeded" && error.budget === specimen.budget), `${specimen.resource}: wrong failure ${JSON.stringify(errors)}`);
        else check(result.stderr.includes(specimen.resource), `${specimen.resource}: wrong diagnostic ${result.stderr}`);
        await success(shell, "1");
        results.push({ resource: specimen.resource, status: result.exitCode });
      } finally { await shell.dispose(); }
    }

    for (const reason of [Object.freeze({ cancelled: "owned reason" }), false]) {
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/held", bytes("held"));
      let entered;
      const entry = new Promise(resolve => { entered = resolve; });
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      let completed;
      const completion = new Promise(resolve => { completed = resolve; });
      let lateWrites = 0;
      const output = [];
      const fs = {
        ...backing,
        async read(_ino, _fh, offset) {
          if (offset !== 0n) return new Uint8Array();
          entered();
          await pending;
          completed();
          return bytes("late host success");
        },
        async create(parent, name, ...args) {
          if (text(name) === "late") lateWrites++;
          return backing.create(parent, name, ...args);
        }
      };
      const active = environment({}, fs);
      const sibling = environment();
      const controller = new AbortController();
      const execution = active.shell.exec(command('const fs = require("node:fs/promises"); await fs.readFile("/held", "utf8"); await fs.writeFile("/late", "wrong"); console.log("late");'), { signal: controller.signal, stdout: { async write(chunk) { output.push(new Uint8Array(chunk)); } } });
      const observed = execution.then(result => ({ result }), error => ({ error }));
      try {
        await entry;
        await success(sibling.shell, 'console.log("sibling")', "sibling\n");
        controller.abort(reason);
        release();
        await completion;
        const outcome = await observed;
        check("error" in outcome && outcome.error === reason, "cancellation identity changed");
        await new Promise(resolve => setTimeout(resolve, 0));
        await success(active.shell, 'console.log("after")', "after\n");
        check(lateWrites === 0 && output.length === 0, "cancelled guest attempted a later effect");
        let absent = false;
        try { await statFusePath(backing, "/late"); } catch (error) { absent = error.code === "ENOENT"; }
        check(absent, "cancelled guest published a later effect");
        results.push({ cancellation: typeof reason, sibling: true, subsequent: true });
      } finally { release(); await Promise.all([active.shell.dispose(), sibling.shell.dispose()]); }
    }

    const defaults = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    try {
      for (const name of ["node", "safejs", "op"]) check(!defaults.commands.has(name), `${name} entered the default preset`);
      results.push("optional commands remain absent from defaults");
    } finally { await defaults.dispose(); }
    console.log("OPTIONAL_NODE_WORKERD_PASS " + JSON.stringify({ cases: results.length, results }));
  },
};
