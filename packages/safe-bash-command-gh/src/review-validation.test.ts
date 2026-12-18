import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGhCommand, createGitHubBackend, type GhHttpRequest } from "./index.js";

const cases = [
  { flags: [], error: "one of --approve" },
  { flags: ["--body", "text"], error: "one of --approve" },
  ...[
    ["--approve", "--request-changes"],
    ["--approve", "--comment"],
    ["--request-changes", "--comment"],
    ["--approve", "--request-changes", "--comment"],
  ].map(flags => ({ flags: [...flags, "--body", "text"], error: "cannot be combined" })),
  ...["--comment", "--request-changes"].flatMap(mode => [
    { flags: [mode], error: "body cannot be blank" },
    { flags: [mode, "--body", ""], error: "body cannot be blank" },
    { flags: [mode, "--body", " \n\t"], error: "body cannot be blank" },
    { flags: [mode, "--body", " text\n"], event: mode === "--comment" ? "COMMENT" : "REQUEST_CHANGES", body: " text\n" },
  ]),
  { flags: ["--approve"], event: "APPROVE" },
  { flags: ["--approve", "--body", ""], event: "APPROVE", body: "" },
  { flags: ["--approve", "--body", "LGTM"], event: "APPROVE", body: "LGTM" },
];

for (const remote of [false, true]) {
  for (const fixture of cases) {
    test(`${remote ? "HTTP" : "offline"} review validates ${JSON.stringify(fixture.flags)}`, async () => {
      const backend = createGitHubBackend();
      const repo = backend.getOrCreateRepo("owner", "repo");
      const pr = backend.createPullRequest(repo, { title: "Review", headRefName: "feature", reviewers: [backend.getActiveUser()] });
      const before = JSON.stringify(pr);
      const requests: GhHttpRequest[] = [];
      const command = createGhCommand({ backend, ...(remote ? { http: async (request: GhHttpRequest) => {
        requests.push(request);
        return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
      } } : {}) });
      let stderr = "";
      const result = await command.execute({
        command: "gh", args: ["pr", "review", String(pr.number), "-R", "owner/repo", ...fixture.flags],
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if ("error" in fixture) {
        assert.equal(result.exitCode, 1, stderr);
        assert.ok(stderr.includes(fixture.error), stderr);
        assert.equal(requests.length, 0);
        assert.equal(JSON.stringify(pr), before);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        if (remote) {
          assert.equal(requests.length, 1);
          assert.equal(requests[0]!.method, "POST");
          assert.equal(requests[0]!.url, `https://api.github.com/repos/owner/repo/pulls/${pr.number}/reviews`);
          assert.deepEqual(JSON.parse(new TextDecoder().decode(requests[0]!.body)), {
            event: fixture.event, ...("body" in fixture ? { body: fixture.body } : {}),
          });
          assert.equal(JSON.stringify(pr), before);
        } else {
          assert.equal(pr.reviews.length, 1);
          assert.equal(pr.reviews[0]!.state, fixture.event === "APPROVE" ? "APPROVED" : fixture.event === "COMMENT" ? "COMMENTED" : "CHANGES_REQUESTED");
          assert.equal(pr.reviews[0]!.body, "body" in fixture ? fixture.body : "");
        }
      }
    });
  }

  for (const source of ["/review.txt", "-"]) {
    test(`${remote ? "HTTP" : "offline"} conflicting review modes do not read ${source}`, async t => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/review.txt", new TextEncoder().encode("text"));
      const open = t.mock.method(fs, "open");
      let stdinReads = 0;
      let requests = 0;
      const backend = createGitHubBackend();
      const pr = backend.createPullRequest(backend.getOrCreateRepo("owner", "repo"), { title: "Review", headRefName: "feature" });
      const command = createGhCommand({ backend, ...(remote ? { http: async () => {
        requests++;
        return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
      } } : {}) });
      let stderr = "";
      const result = await command.execute({
        command: "gh", args: ["pr", "review", "feature", "-R", "owner/repo", "--approve", "--comment", "--body-file", source],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () { stdinReads++; yield new TextEncoder().encode("text"); })(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("cannot be combined"), stderr);
      assert.equal(open.mock.callCount(), 0);
      assert.equal(stdinReads, 0);
      assert.equal(requests, 0);
      assert.deepEqual(pr.reviews, []);
    });
  }
}
