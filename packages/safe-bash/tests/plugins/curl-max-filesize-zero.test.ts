import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl allows max-filesize zero while retaining host download limits", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => new Response("ok");
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  for (const maxDownloadBytes of [2, 1]) {
    const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
      authorize: () => true, limits: { maxDownloadBytes },
    }));
    context.after(() => shell.dispose());
    const result = await shell.exec("curl --max-filesize 0 https://example.test/a");
    assert.equal(result.exitCode, maxDownloadBytes === 2 ? 0 : 63, result.stderr);
    assert.equal(result.stdout, maxDownloadBytes === 2 ? "ok" : "");
  }
});
