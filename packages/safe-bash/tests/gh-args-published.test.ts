import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGitHubBackend } from "safe-bash-command-gh";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh rejects invalid values before changing offline state", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const shell = new Shell({ fs }).use(ghCommands({ backend }));
  try {
    for (const command of [
      "gh issue list -R octocat/flags --limit 12garbage",
      "gh pr create -R octocat/flags -t Title --draft=garbage",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid value"), result.stderr);
    }
    assert.equal(backend.getOrCreateRepo("octocat", "flags").pullRequests.size, 0);
    const valid = await shell.exec("gh issue list -R octocat/flags --limit 12 --json number");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "[]\n");
    assert.equal(valid.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh rejects unknown API flags before sending HTTP", async () => {
  const fs = createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => {
    requests++;
    return { status: 200, headers: {}, body: new TextEncoder().encode('{"ok":true}') };
  } }));
  try {
    const invalid = await shell.exec("gh api items -f title=Title --unknown=value");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("unknown flag: --unknown"), invalid.stderr);
    assert.equal(requests, 0);
    const valid = await shell.exec("gh api items --include=false");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, '{"ok":true}');
    assert.equal(valid.stderr, "");
    assert.equal(requests, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh API cannot pollute prototypes through shell fields", async () => {
  const fs = createMemoryFuseFileSystem();
  const bodies: unknown[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    bodies.push(JSON.parse(new TextDecoder().decode(request.body)));
    return { status: 200, headers: {}, body: new TextEncoder().encode('{}') };
  } }));
  const marker = Object.getOwnPropertyDescriptor(Object.prototype, "auditMarker");
  try {
    const invalid = await shell.exec('gh api probe -f "__proto__[auditMarker]=changed"');
    assert.equal(Reflect.get({}, "auditMarker"), marker?.value);
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("invalid field key"), invalid.stderr);
    assert.equal(bodies.length, 0);
    const valid = await shell.exec('gh api probe -f "constructor[prototype][auditMarker]=changed" -f "user[name]=octocat" -f "items[]=first"');
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(bodies, [{ constructor: { prototype: { auditMarker: "changed" } }, user: { name: "octocat" }, items: ["first"] }]);
    assert.equal(Reflect.get({}, "auditMarker"), marker?.value);
  } finally {
    if (marker) Object.defineProperty(Object.prototype, "auditMarker", marker);
    else Reflect.deleteProperty(Object.prototype, "auditMarker");
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh preserves workflow input names through shell flags and JSON stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const bodies: unknown[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.github.com/repos/owner/repo/actions/workflows/5/dispatches");
    bodies.push(JSON.parse(new TextDecoder().decode(request.body)));
    return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
  } }));
  const inputs = '{"__proto__":"hello","constructor":"build","normal":"value"}';
  try {
    for (const command of [
      'gh workflow run 5 -R owner/repo --ref main -f __proto__=hello -f constructor=build -f normal=value',
      `gh workflow run 5 -R owner/repo --ref main --json <<< '${inputs}'`,
    ]) {
      bodies.length = 0;
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(bodies, [{ ref: "main", inputs: JSON.parse(inputs) }]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh gist filenames select only returned files", async () => {
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  const files = { "a.txt": { content: "Present" } };
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    requests.push(`${request.method} ${request.url}`);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ files })) };
  } }));
  try {
    const missing = await shell.exec("gh gist view abc --filename __proto__");
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "gh: gist file __proto__ not found\n");
    Object.defineProperty(files, "__proto__", { value: { content: "Own file" }, enumerable: true });
    const present = await shell.exec("gh gist view abc --filename __proto__");
    assert.equal(present.exitCode, 0, present.stderr);
    assert.equal(present.stdout, "Own file\n");
    assert.equal(present.stderr, "");
    assert.deepEqual(requests, ["GET https://api.github.com/gists/abc", "GET https://api.github.com/gists/abc"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
