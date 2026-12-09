import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("imports a bundled native loader from a data URL without initializing native storage", async () => {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL("../native/loader.mjs", import.meta.url))],
    bundle: true, platform: "node", format: "esm", write: false,
  });
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    import(workerData).then(
      module => parentPort.postMessage({ loadBinding: typeof module.loadBinding }),
      error => parentPort.postMessage({ error: error.message }),
    );
  `, { eval: true, execArgv: [], workerData: `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0]!.contents).toString("base64")}` });
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    expect(result).toEqual({ loadBinding: "function" });
  } finally { await worker.terminate(); }
});
