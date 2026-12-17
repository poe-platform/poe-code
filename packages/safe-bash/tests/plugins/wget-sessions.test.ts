import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget authenticates and reuses a saved cookie session", async t => {
  const fs = createMemoryFuseFileSystem();
  const sent: { authorization: string | undefined; cookie: string | undefined }[] = [];
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async request => {
    const authorization = request.headers.find(([name]) => name === "Authorization")?.[1];
    const cookie = request.headers.find(([name]) => name === "Cookie")?.[1];
    sent.push({ authorization, cookie });
    const authenticated = authorization === "Basic YWxpY2U6c2VjcmV0" || cookie === "session=ready";
    return { status: authenticated ? 200 : 401, statusText: "", headers: authenticated
      ? [["Set-Cookie", "session=ready; Path=/; Secure"]] : [["WWW-Authenticate", 'Basic realm="private"']],
    body: toByteSource(authenticated ? "private data" : "unauthorized"), async dispose() {} };
  } }));
  t.after(() => shell.dispose());
  const login = await shell.exec("wget -O - --user alice --password secret --save-cookies /cookies --keep-session-cookies https://example.test/login");
  assert.equal(login.exitCode, 0, login.stderr);
  assert.equal(login.stdout, "private data");
  assert.ok(login.stderr.includes("saved"), login.stderr);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/cookies")).includes("\t0\tsession\tready\n"));
  const reused = await shell.exec("wget -O - --load-cookies /cookies https://example.test/private");
  assert.equal(reused.exitCode, 0, reused.stderr);
  assert.equal(reused.stdout, "private data");
  assert.ok(reused.stderr.includes("saved"), reused.stderr);
  assert.deepEqual(sent, [
    { authorization: undefined, cookie: undefined },
    { authorization: "Basic YWxpY2U6c2VjcmV0", cookie: undefined },
    { authorization: undefined, cookie: "session=ready" },
  ]);
});
