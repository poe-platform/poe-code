import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, type GhHttpRequest } from "./index.js";

for (const remote of [false, true]) {
  for (const reason of [undefined, "completed", "not planned", "not_planned", "invalid", ""]) {
    test(`${remote ? "HTTP" : "offline"} issue close reason ${JSON.stringify(reason)}`, async () => {
      const backend = createGitHubBackend();
      const issue = backend.createIssue(backend.getOrCreateRepo("owner", "repo"), { title: "Close me" });
      const before = JSON.stringify(issue);
      const requests: GhHttpRequest[] = [];
      const valid = reason === undefined || reason === "completed" || reason === "not planned";
      const command = createGhCommand({ backend, ...(remote ? { http: async (request: GhHttpRequest) => {
        requests.push(request);
        const body = JSON.parse(new TextDecoder().decode(request.body));
        const accepted = request.method !== "PATCH" || body.state_reason === undefined || ["completed", "not_planned"].includes(body.state_reason);
        return { status: accepted ? 200 : 422, headers: {}, body: new TextEncoder().encode(JSON.stringify(accepted ? {} : { message: "Invalid state_reason" })) };
      } } : {}) });
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        const result = await command.execute({
          command: "gh", args: ["issue", "close", String(issue.number), "-R", "owner/repo", "--comment", "Closing", ...(reason === undefined ? [] : ["--reason", reason])],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, valid ? 0 : 1, stderr);
        if (!valid) {
          assert.ok(stderr.includes('must be "completed" or "not planned"'), stderr);
          assert.deepEqual(requests, []);
          assert.equal(JSON.stringify(issue), before);
        } else if (remote) {
          assert.deepEqual(requests.map(request => ({ method: request.method, url: request.url, body: JSON.parse(new TextDecoder().decode(request.body)) })), [
            { method: "POST", url: `https://api.github.com/repos/owner/repo/issues/${issue.number}/comments`, body: { body: "Closing" } },
            { method: "PATCH", url: `https://api.github.com/repos/owner/repo/issues/${issue.number}`, body: { state: "closed", ...(reason === undefined ? {} : { state_reason: reason === "not planned" ? "not_planned" : "completed" }) } },
          ]);
          assert.equal(JSON.stringify(issue), before);
        } else {
          assert.equal(issue.state, "CLOSED");
          assert.equal(issue.stateReason, reason === "not planned" ? "NOT_PLANNED" : "COMPLETED");
          assert.deepEqual(issue.comments.map(comment => comment.body), ["Closing"]);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}

for (const failingMethod of ["POST", "PATCH"]) {
  test(`HTTP issue close propagates ${failingMethod} errors`, async () => {
    const methods: string[] = [];
    const command = createGhCommand({ http: async request => {
      methods.push(request.method);
      return { status: request.method === failingMethod ? 403 : 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(request.method === failingMethod ? { message: "Forbidden" } : {})) };
    } });
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      const result = await command.execute({
        command: "gh", args: ["issue", "close", "1", "-R", "owner/repo", "--reason", "not planned", "--comment", "Closing"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("HTTP 403"), stderr);
      assert.ok(stderr.includes("Forbidden"), stderr);
      assert.deepEqual(methods, failingMethod === "POST" ? ["POST"] : ["POST", "PATCH"]);
    } finally {
      await fs.destroy();
    }
  });
}
