import { Buffer } from "node:buffer";
import { Shell, agentCommands, rsvgConvertCommands } from "../../safe-bash/dist/index.js";
import { createFuseFileSystem } from "../src/fuse-bridge.js";
import { BridgeClient } from "./client.mjs";
import { writeFrame } from "./transport.mjs";

const client = new BridgeClient(process.stdin, process.stdout);

async function main() {
  const req = await client.initial;
  const fs = await createFuseFileSystem(client.request, client.registerSource);
  let shell;
  let timer;
  let response;
  const controller = new AbortController();
  client.closed.then(() => controller.abort(new Error("Bridge connection closed")));
  try {
    shell = new Shell({ fs, cwd: req.cwd || "/", env: req.env || {} })
      .use(agentCommands()).use(rsvgConvertCommands());

    // The host explicitly supplies the trusted Pyodide runtime; never use host Python.
    const runtimeModuleURL = process.env.SAFE_BASH_PYODIDE_MODULE_URL;
    if (runtimeModuleURL) {
      const { pythonExecutorCommands } = await import("../../safe-bash/dist/commands/python/executor.js");
      const { createNodePythonWorker } = await import("../../safe-bash/dist/commands/python/node.js");
      shell.use(pythonExecutorCommands({
        createWorker: () => createNodePythonWorker({ runtimeModuleURL, trustedPython: true }),
      }));
    }
    const session = shell.createSession();
    if (typeof req.timeoutMs === "number" && req.timeoutMs > 0) {
      timer = setTimeout(() => controller.abort(new Error("Command timed out")), req.timeoutMs);
    }
    try {
      const result = await session.exec(req.script, {
        cwd: req.cwd || "/",
        env: req.env || {},
        stdin: Buffer.from(req.stdinBase64 ?? "", "base64"),
        signal: controller.signal,
      });
      const state = session.state;
      response = {
        stdoutBase64: Buffer.from(result.stdoutBytes).toString("base64"),
        stderr: result.stderr ?? "",
        exitCode: result.exitCode,
        cwd: state?.cwd || req.cwd || "/",
        env: state?.variables ? Object.fromEntries(Object.entries(state.variables).map(([key, value]) => [key, String(value)])) : req.env || {},
      };
    } catch (error) {
      if (!controller.signal.aborted && typeof error?.exitCode !== "number") throw error;
      response = {
        ...(controller.signal.aborted && { timedOut: true }),
        stdoutBase64: "",
        stderr: `${error.message || String(error)}\n`,
        exitCode: controller.signal.aborted ? 124 : error.exitCode,
        cwd: req.cwd || "/",
        env: req.env || {},
      };
    }
  } finally {
    if (timer) clearTimeout(timer);
    try { await shell?.dispose(); }
    finally { await fs.destroy(); }
  }
  // Retire this invocation's references before reporting completion. Storage
  // remains owned by Rust, including retained handles held by other callers.
  await writeFrame(process.stdout, 9, 0, Buffer.from(JSON.stringify(response)));
}

try {
  await main();
} catch (error) {
  await writeFrame(process.stdout, 10, 0, Buffer.from(error instanceof Error ? error.message : String(error))).catch(() => {});
  process.exitCode = 1;
} finally {
  await client.close();
}
