import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile, mkdirFusePath, symlinkFusePath, statFusePath } from "safe-bash-contracts/filesystem";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { makeZipEntry, writeZipArchive } from "safe-bash-zip-engine/zip-format";
import { DEFAULT_ARCHIVE_LIMITS } from "safe-bash-io-engine/commands/archive/internal";
import { createGhCommand, type GhHttpRequest, type GhHttpResponse, type GhCommandOptions } from "./index.js";

const encoder = new TextEncoder();
const signal = new AbortController().signal;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}): GhHttpResponse => ({ status, headers, body: encoder.encode(JSON.stringify(data)) });
const bytes = (body: Uint8Array): GhHttpResponse => ({ status: 200, headers: {}, body });
const redirect = (location: string): GhHttpResponse => ({ status: 302, headers: { Location: location }, body: new Uint8Array() });
const release = { id: 7, tag_name: "v1", upload_url: "https://uploads.github.com/repos/o/r/releases/7/assets{?name,label}" };
const asset = { id: 8, name: "file.bin" };
const run = { id: 12, name: "CI", status: "completed", conclusion: "failure" };
const job = { id: 13, name: "build", run_id: 12, conclusion: "failure", steps: [{ number: 1, name: "Setup", conclusion: "success" }, { number: 2, name: "Test", conclusion: "failure" }] };
function harness(reply: (request: GhHttpRequest) => GhHttpResponse | Promise<GhHttpResponse>, limits?: GhCommandOptions["limits"]) {
  const requests: GhHttpRequest[] = [];
  const fs = createMemoryFuseFileSystem();
  const command = createGhCommand({ http: async request => { requests.push(request); return reply(request); }, ...(limits ? { limits } : {}) });
  const registerCleanup = () => {};
  return { fs, requests, registerCleanup, async run(args: string[], abort = signal) {
    const output: number[] = [];
    let stderr = "";
    const result = await command.execute({ command: "gh", args: [...args, "-R", "o/r"], fs, cwd: "/", env: {}, signal: abort, registerCleanup,
      stdin: (async function* () {})(), stdout: { async write(data) { output.push(...data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
    return { ...result, stderr, stdout: new TextDecoder().decode(Uint8Array.from(output)), bytes: Uint8Array.from(output) };
  } };
}
async function zip(files: Record<string, string>, symlink = false) {
  const entries = [];
  for (const [name, content] of Object.entries(files)) entries.push(await makeZipEntry(name, encoder.encode(content), { modified: new Date("2026-01-01"), mode: symlink ? 0o120777 : 0o100644, directory: false, symlink }, DEFAULT_ARCHIVE_LIMITS, signal));
  return writeZipArchive({ entries, comment: new Uint8Array() }, DEFAULT_ARCHIVE_LIMITS, signal);
}

test("release download follows sanitized redirects and preserves binary output", async () => {
  const body = Uint8Array.of(0, 255, 128, 10);
  const h = harness(request => {
    assert.equal(request.headers.authorization, undefined);
    if (request.url.endsWith("/tags/v1")) return json(release);
    if (request.url.includes("/7/assets?")) return json([asset]);
    if (request.url.endsWith("/assets/8")) { assert.equal(request.headers.accept, "application/octet-stream"); return redirect("https://assets.example/file"); }
    assert.equal(request.url, "https://assets.example/file");
    return bytes(body);
  });
  const result = await h.run(["release", "download", "v1", "-p", "*.bin", "-O", "-"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, body);
  assert.equal(h.requests.length, 4);
});

test("release selection paginates and preserves existing files unless clobbered", async () => {
  const h = harness(request => request.url.endsWith("/latest") ? json(release) : request.url.includes("page=2") ? json([asset]) : request.url.includes("/7/assets?") ? json([{ id: 9, name: "ignore.txt" }], 200, { link: '<https://api.github.com/repos/o/r/releases/7/assets?page=2>; rel="next"' }) : bytes(encoder.encode("new")));
  await writeFuseFile(h.fs, "/file.bin", encoder.encode("old"));
  assert.equal((await h.run(["release", "download", "-p", "*.bin"])).exitCode, 1);
  assert.equal((await h.run(["release", "download", "-p", "*.bin", "--skip-existing"])).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, "/file.bin")), "old");
  assert.equal((await h.run(["release", "download", "-p", "*.bin", "--clobber"])).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, "/file.bin")), "new");
});

test("release archive downloads use real API bytes and validate format", async () => {
  const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : bytes(encoder.encode("archive")));
  const result = await h.run(["release", "download", "v1", "-A", "zip", "-O", "archive.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.at(-1)?.url, "https://api.github.com/repos/o/r/zipball/v1");
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, "/archive.zip")), "archive");
  assert.equal((await h.run(["release", "download", "v1", "-A", "rar"])).exitCode, 1);
});

test("release uploads use VFS bytes and clobber deletes the old asset first", async () => {
  const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : request.method === "GET" ? json([asset]) : json({}, request.method === "DELETE" ? 204 : 201));
  await writeFuseFile(h.fs, "/file.bin", Uint8Array.of(0, 255));
  assert.equal((await h.run(["release", "upload", "v1", "file.bin#label"])).exitCode, 1);
  h.requests.length = 0;
  const result = await h.run(["release", "upload", "v1", "file.bin#my label", "--clobber"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(h.requests.map(request => request.method), ["GET", "GET", "DELETE", "POST"]);
  const upload = h.requests.at(-1)!;
  assert.equal(new URL(upload.url).hostname, "uploads.github.com");
  assert.equal(new URL(upload.url).searchParams.get("label"), "my label");
  assert.deepEqual(upload.body, Uint8Array.of(0, 255));
});

test("delete-asset reports missing names and HTTP failures", async () => {
  const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : request.method === "GET" ? json([asset]) : json({ message: "denied" }, 403));
  assert.equal((await h.run(["release", "delete-asset", "v1", "missing", "-y"])).exitCode, 1);
  const result = await h.run(["release", "delete-asset", "v1", "file.bin", "-y"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /HTTP 403/u);
});

test("run downloads extract real ZIPs, paginate artifacts and separate multiple names", async () => {
  const archive = await zip({ "nested/data.txt": "payload" });
  const h = harness(request => request.url.includes("page=2") ? json({ artifacts: [{ id: 2, name: "second" }] }) : request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "first" }] }, 200, { link: '<https://api.github.com/repos/o/r/actions/runs/12/artifacts?page=2>; rel="next"' }) : request.url.endsWith("/zip") ? redirect("https://assets.example/archive") : bytes(archive));
  const result = await h.run(["run", "download", "12", "-D", "output"]);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const name of ["first", "second"]) assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, `/output/${name}/nested/data.txt`)), "payload");
});

test("run download supports repository-wide name/glob selection and extracts one artifact directly", async () => {
  const archive = await zip({ "data.txt": "payload" });
  const h = harness(request => request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build-linux" }, { id: 2, name: "other" }] }) : bytes(archive));
  const result = await h.run(["run", "download", "-p", "build-*", "-D", "output"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new URL(h.requests[0]!.url).pathname, "/repos/o/r/actions/artifacts");
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, "/output/data.txt")), "payload");
});

test("untrusted ZIP paths and symlinks cannot escape the selected directory", async () => {
  for (const name of ["../escape", "/escape", "nested/../../escape", "C:/escape", "nested\\escape"]) {
    const placeholder = "x".repeat(name.length);
    const archive = await zip({ [placeholder]: "bad" });
    const needle = encoder.encode(placeholder);
    for (let offset = 0; offset <= archive.length - needle.length; offset++) {
      if (needle.every((value, index) => archive[offset + index] === value)) archive.set(encoder.encode(name), offset);
    }
    const h = harness(request => request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build" }] }) : bytes(archive));
    assert.equal((await h.run(["run", "download", "12", "-D", "output"])).exitCode, 1, name);
    await assert.rejects(statFusePath(h.fs, "/escape"));
  }
  const archive = await zip({ link: "/escape" }, true);
  const h = harness(request => request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build" }] }) : bytes(archive));
  assert.equal((await h.run(["run", "download", "12"])).exitCode, 1);
});

test("existing symlink parents cannot redirect artifact writes", async () => {
  const archive = await zip({ "nested/data.txt": "bad" });
  const h = harness(request => request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build" }] }) : bytes(archive));
  await mkdirFusePath(h.fs, "/output");
  await mkdirFusePath(h.fs, "/outside");
  await symlinkFusePath(h.fs, "/outside", "/output/nested");
  assert.equal((await h.run(["run", "download", "12", "-D", "output"])).exitCode, 1);
  await assert.rejects(statFusePath(h.fs, "/outside/data.txt"));
});

test("archive output bytes, members and HTTP request budgets are enforced", async () => {
  const archive = await zip({ one: "12345", two: "67890" });
  for (const limits of [{ maxOutputBytes: 7 }, { maxFiles: 1 }, { maxHttpRequests: 1 }]) {
    const h = harness(request => request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build" }] }) : bytes(archive), limits);
    assert.equal((await h.run(["run", "download", "12"])).exitCode, 1, JSON.stringify(limits));
  }
});

test("run logs read the GitHub ZIP protocol and filter failed steps", async () => {
  const archive = await zip({ "build/1_Setup.txt": "setup line\n", "build/2_Test.txt": "test line\n" });
  const h = harness(request => {
    assert.equal(request.headers.accept, "application/vnd.github+json");
    return request.url.endsWith("/runs/12") ? json(run) : request.url.includes("/jobs?") ? json({ jobs: [job] }) : request.url.endsWith("/runs/12/logs") ? redirect("https://assets.example/logs") : bytes(archive);
  });
  const result = await h.run(["run", "view", "12", "--log-failed", "--exit-status"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "build\tTest\ttest line\n");
  assert.equal(result.stderr, "");
});

test("job logs fall back to the redirected text endpoint when missing from the archive", async () => {
  const archive = await zip({});
  const h = harness(request => request.url.endsWith("/jobs/13") ? json(job) : request.url.endsWith("/runs/12") ? json(run) : request.url.endsWith("/runs/12/logs") ? bytes(archive) : request.url.endsWith("/jobs/13/logs") ? redirect("https://assets.example/job-log") : bytes(encoder.encode("plain log\n")));
  const result = await h.run(["run", "view", "--job", "13", "--log"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /plain log/u);
});

test("watch polls until real completion and preserves failure exit status", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(() => json(h.requests.length === 1 ? { ...run, status: "in_progress", conclusion: null } : run));
  const pending = h.run(["run", "watch", "12", "--interval", "1", "--exit-status"]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(h.requests.length, 1);
  t.mock.timers.tick(1000);
  const result = await pending;
  assert.equal(result.exitCode, 1);
  assert.equal(h.requests.length, 2);
});

test("watch cancellation interrupts polling sleep and request exhaustion never waits again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const h = harness(() => json({ ...run, status: "in_progress", conclusion: null }));
  const pending = h.run(["run", "watch", "12"], controller.signal);
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort();
  await rejected;
  const bounded = harness(() => json({ ...run, status: "in_progress" }), { maxHttpRequests: 1 });
  const result = await bounded.run(["run", "watch", "12"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /request limit/u);
});

test("redirect cycles, unsafe schemes, empty selection and expired artifacts fail", async () => {
  for (const response of [redirect("https://api.github.com/repos/o/r/releases/assets/8"), redirect("http://assets.example/file")]) {
    const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : request.url.includes("/7/assets?") ? json([asset]) : response);
    assert.equal((await h.run(["release", "download", "v1"])).exitCode, 1);
  }
  for (const artifacts of [[], [{ id: 1, name: "expired", expired: true }]]) {
    const h = harness(() => json({ artifacts }));
    assert.equal((await h.run(["run", "download", "12"])).exitCode, 1);
  }
});

test("log archives map sanitized job names and step numbers, not step titles", async () => {
  const archive = await zip({ "build  test/2_server-truncated-name.txt": "\ufeffline\u001b[31m\u009b\r\n" });
  const h = harness(request => request.url.endsWith("/runs/12") ? json(run) : request.url.includes("/jobs?") ? json({ jobs: [{ ...job, name: "build / test:" }] }) : bytes(archive));
  const result = await h.run(["run", "view", "12", "--log-failed"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "build / test:\tTest\t\ufeffline^[[31m^[\n");
});

test("whole-job ZIP logs take precedence over HTTP fallback", async () => {
  const archive = await zip({ "0_build.txt": "whole job\n" });
  const h = harness(request => request.url.endsWith("/runs/12") ? json(run) : request.url.includes("/jobs?") ? json({ jobs: [job] }) : request.url.endsWith("/runs/12/logs") ? bytes(archive) : json({ message: "not found" }, 404));
  const result = await h.run(["run", "view", "12", "--log"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "build\tUNKNOWN STEP\twhole job\n");
  assert.equal(h.requests.length, 3);
});

test("failed log selection includes timed-out jobs and never falls back when other step logs exist", async () => {
  const archive = await zip({ "build/1_Setup.txt": "successful\n" });
  const h = harness(request => request.url.endsWith("/runs/12") ? json(run) : request.url.includes("/jobs?") ? json({ jobs: [{ ...job, conclusion: "timed_out" }] }) : request.url.endsWith("/runs/12/logs") ? bytes(archive) : json({}, 404));
  const result = await h.run(["run", "view", "12", "--log-failed"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(h.requests.length, 3);
});

test("upload input budgets fail before clobber deletes and cancelled downloads create no files", async () => {
  const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : json([asset]), { maxInputBytes: 1 });
  await writeFuseFile(h.fs, "/file.bin", Uint8Array.of(1, 2));
  assert.equal((await h.run(["release", "upload", "v1", "file.bin", "--clobber"])).exitCode, 1);
  assert.ok(h.requests.every(request => request.method === "GET"));
  const controller = new AbortController();
  const cancelled = harness(request => {
    if (request.url.endsWith("/tags/v1")) return json(release);
    if (request.url.includes("/7/assets?")) return json([asset]);
    controller.abort();
    return bytes(Uint8Array.of(1));
  });
  await assert.rejects(cancelled.run(["release", "download", "v1"], controller.signal), { name: "AbortError" });
  await assert.rejects(statFusePath(cancelled.fs, "/file.bin"));
});

test("release create verifies the tag, generates notes, then uploads exact VFS assets", async () => {
  const h = harness(request => {
    if (request.url.endsWith("/git/ref/tags/v2")) return json({ object: { type: "tag", sha: "tag-sha" } });
    if (request.url.endsWith("/generate-notes")) return json({ name: "Generated title", body: "Generated notes" });
    if (request.url.endsWith("/releases")) return json({ ...release, tag_name: "v2", html_url: "https://github.com/o/r/releases/tag/v2" }, 201);
    return json({ id: 10 }, 201);
  });
  await writeFuseFile(h.fs, "/file.bin", Uint8Array.of(1, 255));
  const result = await h.run(["release", "create", "v2", "file.bin#asset label", "--verify-tag", "--generate-notes", "--notes-start-tag", "v1", "--notes", "Preface", "--latest=false"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "https://github.com/o/r/releases/tag/v2\n");
  const creation = h.requests.find(request => request.url.endsWith("/releases"))!;
  assert.deepEqual(JSON.parse(new TextDecoder().decode(creation.body)), { tag_name: "v2", name: "Generated title", body: "Preface\n\nGenerated notes", draft: false, prerelease: false, make_latest: "false" });
  assert.equal(creation.headers["content-type"], "application/json");
  assert.deepEqual(h.requests.at(-1)?.body, Uint8Array.of(1, 255));
  assert.equal(new URL(h.requests.at(-1)!.url).searchParams.get("label"), "asset label");
});

test("notes-from-tag uses annotation or commit messages and file notes can be edited", async () => {
  for (const type of ["tag", "commit"]) {
    const h = harness(request => request.url.includes("/git/ref/tags/") ? json({ object: { type, sha: "sha" } }) : request.url.endsWith("/sha") ? json(type === "tag" ? { message: "Tag notes" } : { commit: { message: "Commit notes" } }) : request.method === "GET" ? json(release) : json({ ...release, html_url: "release-url" }, 201));
    const result = await h.run(["release", "create", "v1", "--notes-from-tag"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(new TextDecoder().decode(h.requests.at(-1)!.body)).body, type === "tag" ? "Tag notes" : "Commit notes");
    await writeFuseFile(h.fs, "/notes.md", encoder.encode("File notes"));
    assert.equal((await h.run(["release", "edit", "v1", "-F", "notes.md", "--draft=false"])).exitCode, 0);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests.at(-1)!.body)), { body: "File notes", draft: false });
  }
});

test("release creation validates missing assets and tags before mutation, cleanup-tag deletes both remote objects", async () => {
  const h = harness(request => request.method === "GET" ? request.url.includes("/git/ref/") ? json({ message: "missing" }, 404) : json(release) : json({}, 204));
  assert.equal((await h.run(["release", "create", "v1", "missing.bin"])).exitCode, 1);
  assert.ok(h.requests.every(request => request.method === "GET"));
  assert.equal((await h.run(["release", "create", "v1", "--verify-tag"])).exitCode, 1);
  assert.ok(h.requests.every(request => request.method === "GET"));
  h.requests.length = 0;
  const result = await h.run(["release", "delete", "v1", "--cleanup-tag", "-y"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(h.requests.map(request => [request.method, new URL(request.url).pathname]), [["GET", "/repos/o/r/releases/tags/v1"], ["DELETE", "/repos/o/r/releases/7"], ["DELETE", "/repos/o/r/git/refs/tags/v1"]]);
});

test("separate downloads share the caller's filesystem output budget", async () => {
  for (const family of ["release", "run"]) {
    const archive = await zip({ "file.bin": "1234" });
    const h = harness(request => request.url.endsWith("/tags/v1") ? json(release) : request.url.includes("/7/assets?") ? json([asset]) : request.url.includes("/artifacts?") ? json({ artifacts: [{ id: 1, name: "build" }] }) : bytes(family === "release" ? encoder.encode("1234") : archive));
    let remaining = 6;
    bindFileOutputBudget(h, sink => ({ async write(chunk) {
      if (chunk.length > remaining) throw new Error("shared shell output limit exceeded");
      remaining -= chunk.length;
      await sink.write(chunk);
    } }));
    assert.equal((await h.run([family, "download", family === "release" ? "v1" : "12", "--dir", "first"])).exitCode, 0);
    const result = await h.run([family, "download", family === "release" ? "v1" : "12", "--dir", "second"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /shared shell output limit/u);
    await assert.rejects(statFusePath(h.fs, "/second/file.bin"));
    assert.equal(remaining, 2);
  }
});
