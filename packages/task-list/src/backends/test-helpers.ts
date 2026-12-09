import { setImmediate } from "node:timers/promises";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { dirname, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { vi, onTestFinished } from "vitest";
import type { GhClient } from "./gh-issues-client.js";

export async function createFs(files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [file, text] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(file), { recursive: true });
    await writeFuseFile(fs, file, new TextEncoder().encode(text));
  }
  return fs;
}

export function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve: () => void = () => {
    throw new Error("Deferred promise resolved before initialization.");
  };
  const promise = new Promise<void>((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
}

export function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

export async function waitForCondition(condition: () => boolean): Promise<void> {
  if (condition()) return;
  await setImmediate();
  if (condition()) return;

  throw new Error("Condition was not met in time.");
}

export class MockGhClient implements GhClient {
  readonly calls: Array<{ query: string; variables: Record<string, unknown> }> = [];

  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    this.calls.push({ query, variables });
    const response = this.responses.shift();
    if (response === undefined) {
      throw new Error("Unexpected GraphQL request.");
    }

    if (response instanceof Error) {
      throw response;
    }

    if (typeof response === "function") {
      return (await response(query, variables)) as T;
    }

    return response as T;
  }

  constructor(private readonly responses: unknown[]) {}
}

export function createFetchMock(responses: Response[]): typeof fetch {
  return vi.fn(async () => {
    const response = responses.shift();
    if (response === undefined) {
      throw new Error("Unexpected fetch call.");
    }
    return response;
  }) as unknown as typeof fetch;
}

export function graphqlResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

/** Observe only directory spellings for fault injection; operations keep native authority. */
export async function entryPath(
  fs: FuseFileSystem,
  parent: FuseInode,
  name: Uint8Array
): Promise<string> {
  const directory = new TextDecoder().decode((await fs.getpath!(parent)).bytes());
  return (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
}
