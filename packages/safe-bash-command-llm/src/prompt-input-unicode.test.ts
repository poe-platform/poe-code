import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLlmCommand } from "./command.js";
import type { LlmInputSource, LlmSourceRequest } from "./types.js";

// Recorded with llm 0.27.1 and a deterministic echo model: stdin text, including
// leading U+FEFF, is preserved and joined to a positional prompt with one space.
const inputs = ["\uFEFFtext", "\uFEFF", "\uFEFF\uFEFFtext", "text\uFEFFinside", "text", "🙂é"];
const routes = [
  { name: "stdin", positional: "", template: undefined },
  { name: "stdin and positional", positional: "question", template: undefined },
  { name: "prompt template", positional: "question", template: "prompt" },
  { name: "system template", positional: "question", template: "system" },
] as const;

async function readSource(source: LlmInputSource): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source.bytes) chunks.push(chunk.slice());
  return Buffer.concat(chunks).toString("utf8");
}

for (const source of [false, true]) {
  for (const split of [false, true]) {
    for (const input of inputs) {
      for (const route of routes) {
        test(`llm 0.27.1 preserves ${JSON.stringify(input)}: ${route.name}, source=${source}, split=${split}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const encoder = new TextEncoder();
          const args = ["--no-log"];
          if (route.positional) args.push(route.positional);
          if (route.template) {
            await writeFuseFile(fs, "/template.yaml", encoder.encode(`${route.template}: '[$input]'\n`));
            args.push("-t", "/template.yaml");
          }
          const received: { prompt: string; system: string | undefined }[] = [];
          const command = createLlmCommand({ defaultModel: "fixture", providers: [{
            name: "echo", models: [{ id: "fixture" }],
            async *complete(request) {
              assert.equal(source, false, "source provider must not fall back to complete");
              received.push({ prompt: request.prompt, system: request.system });
              yield "OK";
            },
            ...(source ? { async *completeSources(request: LlmSourceRequest) {
              received.push({ prompt: await readSource(request.prompt),
                system: request.system === undefined ? undefined : await readSource(request.system) });
              yield "OK";
            } } : {}),
          }] });
          const bytes = encoder.encode(input);
          let stdout = "", stderr = "";
          const result = await command.execute({ command: "llm", args, fs, cwd: "/", env: {},
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              if (split) for (const byte of bytes) yield Uint8Array.of(byte);
              else yield bytes;
            } },
            stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString("utf8"); } },
            stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString("utf8"); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.equal(stdout, "OK\n");
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()),
            route.template ? ["template.yaml"] : [], "command staging must be removed");
          const combined = input + (route.positional ? ` ${route.positional}` : "");
          assert.deepEqual(received, [{
            prompt: route.template === "prompt" ? `[${combined}]` : combined,
            system: route.template === "system" ? `[${combined}]` : undefined,
          }]);
        });
      }
    }
  }
}
