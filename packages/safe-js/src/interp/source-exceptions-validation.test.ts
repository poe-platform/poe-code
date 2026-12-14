import { describe, expect, it } from "vitest";

import { dump, dumpCurrent } from "../dump.js";
import { hostErrorData } from "../error/shape.js";
import { hashSource } from "../parse/hash.js";
import { restore } from "../restore.js";
import { run } from "../run.js";
import { DUMP_FORMAT_VERSION, EXECUTION_SEMANTICS } from "../snapshot/dump-format.js";
import { Budget } from "./budget.js";
import { declareHostOperation } from "./host-bridge.js";
import { createSandboxClosure, createSandboxPromise } from "./values.js";

// Expected values recorded with Node.js v26.15.0 across all execution/capture paths.
const values = [
  ["domain record", '{ name: "DomainFailure", message: "retry" }', {
  same: true,
  readers: [ true, true, true, true ],
  aliases: [ true, true, true ],
  metadata: {
    name: 'DomainFailure',
    message: 'retry',
    stack: 'provided-stack',
    code: 'RETRY',
    retryable: true,
    optional: undefined,
    zero: 0,
    disabled: false,
    annotation: 'recovered'
  },
  keys: [
    'annotation', 'cause',
    'code',       'context',
    'disabled',   'labels',
    'message',    'name',
    'optional',   'retryable',
    'stack',      'zero'
  ],
  context: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  cause: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  labels: [ 'original', 'catch' ],
  errorInstance: false,
  typeErrorInstance: false
}],
  ["Error-shaped record", '{ name: "Error", message: "retry" }', {
  same: true,
  readers: [ true, true, true, true ],
  aliases: [ true, true, true ],
  metadata: {
    name: 'Error',
    message: 'retry',
    stack: 'provided-stack',
    code: 'RETRY',
    retryable: true,
    optional: undefined,
    zero: 0,
    disabled: false,
    annotation: 'recovered'
  },
  keys: [
    'annotation', 'cause',
    'code',       'context',
    'disabled',   'labels',
    'message',    'name',
    'optional',   'retryable',
    'stack',      'zero'
  ],
  context: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  cause: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  labels: [ 'original', 'catch' ],
  errorInstance: false,
  typeErrorInstance: false
}],
  ["TypeError-shaped record", '{ name: "TypeError", message: "retry" }', {
  same: true,
  readers: [ true, true, true, true ],
  aliases: [ true, true, true ],
  metadata: {
    name: 'TypeError',
    message: 'retry',
    stack: 'provided-stack',
    code: 'RETRY',
    retryable: true,
    optional: undefined,
    zero: 0,
    disabled: false,
    annotation: 'recovered'
  },
  keys: [
    'annotation', 'cause',
    'code',       'context',
    'disabled',   'labels',
    'message',    'name',
    'optional',   'retryable',
    'stack',      'zero'
  ],
  context: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  cause: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  labels: [ 'original', 'catch' ],
  errorInstance: false,
  typeErrorInstance: false
}],
  ["plain record", "{}", {
  same: true,
  readers: [ true, true, true, true ],
  aliases: [ true, true, true ],
  metadata: {
    name: undefined,
    message: undefined,
    stack: 'provided-stack',
    code: 'RETRY',
    retryable: true,
    optional: undefined,
    zero: 0,
    disabled: false,
    annotation: 'recovered'
  },
  keys: [
    'annotation', 'cause',
    'code',       'context',
    'disabled',   'labels',
    'optional',   'retryable',
    'stack',      'zero'
  ],
  context: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  cause: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  labels: [ 'original', 'catch' ],
  errorInstance: false,
  typeErrorInstance: false
}],
  ["genuine TypeError", 'new TypeError("retry")', {
  same: true,
  readers: [ true, true, true, true ],
  aliases: [ true, true, true ],
  metadata: {
    name: 'TypeError',
    message: 'retry',
    stack: 'provided-stack',
    code: 'RETRY',
    retryable: true,
    optional: undefined,
    zero: 0,
    disabled: false,
    annotation: 'recovered'
  },
  keys: undefined,
  context: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  cause: { job: 'alpha', attempts: [ 'caught' ], nested: { count: 3 } },
  labels: [ 'original', 'catch' ],
  errorInstance: true,
  typeErrorInstance: true
}],
  ["string", '"retry"', { same: true, caught: 'retry', readers: [ true, true ] }],
  ["number", "42", { same: true, caught: 42, readers: [ true, true ] }],
  ["false", "false", { same: true, caught: false, readers: [ true, true ] }],
  ["null", "null", { same: true, caught: null, readers: [ true, true ] }],
  ["undefined", "undefined", { same: true, caught: undefined, readers: [ true, true ] }]
] as const;

function exceptionSource(initializer: string, operation: string, checkpoint = "none") {
  return `
    const reason = ${initializer};
    const context = { job: "alpha", attempts: [], nested: { count: 0 } };
    const labels = ["original"];
    const objectReason = reason !== null && typeof reason === "object";
    if (objectReason) {
      reason.code = "RETRY";
      reason.retryable = true;
      reason.context = context;
      reason.cause = context;
      reason.labels = labels;
      reason.stack = "provided-stack";
      reason.optional = undefined;
      reason.zero = 0;
      reason.disabled = false;
    }
    let caught;
    const readers = [() => reason, () => caught, () => context, () => labels];
    try {
      ${checkpoint === "before" ? "await wait();" : ""}
      ${operation}
    } catch (error) {
      caught = error;
      if (objectReason) {
        error.context.attempts.push("caught");
        error.context.nested.count += 1;
        error.labels.push("catch");
        error.annotation = "recovered";
      }
      ${checkpoint === "after" ? "await wait();" : ""}
    }
    if (objectReason) {
      reason.context.nested.count += 2;
      return {
        same: caught === reason,
        readers: [readers[0]() === caught, readers[1]() === reason, readers[2]() === caught.context, readers[3]() === caught.labels],
        aliases: [caught.context === context, caught.cause === context, caught.labels === labels],
        metadata: { name: caught.name, message: caught.message, stack: caught.stack, code: caught.code, retryable: caught.retryable, optional: caught.optional, zero: caught.zero, disabled: caught.disabled, annotation: reason.annotation },
        keys: caught instanceof Error ? undefined : Object.keys(caught).sort(),
        context: reason.context,
        cause: caught.cause,
        labels,
        errorInstance: caught instanceof Error,
        typeErrorInstance: caught instanceof TypeError
      };
    }
    return { same: caught === reason, caught, readers: [readers[0]() === caught, readers[1]() === reason] };
  `;
}

function deferred() {
  let resolve!: (value: undefined) => void;
  const promise = new Promise<undefined>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe.each(values)("independent source value: %s", (name, initializer, expected) => {
  it.each([
    [
      "cross-function",
      "function leaf() { throw reason; } function middle() { return leaf(); } middle();"
    ],
    [
      "cross-await",
      "async function leaf() { await 0; throw reason; } async function middle() { return await leaf(); } await middle();"
    ],
    [
      "rethrow-finally",
      "try { await Promise.reject(reason); } catch (inner) { await 0; throw inner; } finally { await 0; }"
    ]
  ].filter(([path]) => path === "cross-function" || name === "domain record" || name === "genuine TypeError"))(
    "retains metadata, aliases and bidirectional mutations across %s",
    async (_path, operation) => {
      const source = exceptionSource(initializer, operation);
      const result = await run(source, { budget: new Budget({ maxSteps: 10_000 }) });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.returnValue).toEqual(expected);
    }
  );
});

describe("finite before/after catch checkpoints and current capture restoration", () => {
  it.each(
    values.flatMap(([name, initializer, expected]) =>
      ["before", "after"].flatMap((position) =>
        ["next", "current"].map((capture) => ({ name, initializer, expected, position, capture }))
      )
    ).filter(({ name, position, capture }) =>
      position === "before" && capture === "next" ||
      ["domain record", "genuine TypeError", "string", "undefined"].includes(name)
    )
  )(
    "restores $name at $position using $capture capture",
    async ({ initializer, expected, position, capture }) => {
      const source = exceptionSource(
        initializer,
        "function leaf() { throw reason; } leaf();",
        position
      );
      const pending = deferred();
      const entered = deferred();
      const result = run(source, {
        budget: new Budget({ maxSteps: 10_000 }),
        bindings: {
          wait:
            capture === "current"
              ? createSandboxClosure({
                  async: true,
                  call: () => {
                    entered.resolve(undefined);
                    return createSandboxPromise(pending.promise);
                  },
                  name: "wait"
                })
              : declareHostOperation(async () => {
                  entered.resolve(undefined);
                  await pending.promise;
                }, "re-issue")
        }
      });
      let snapshot;
      try {
        if (capture === "current") await entered.promise;
        snapshot = JSON.parse(await (capture === "current" ? dumpCurrent(result) : dump(result)));
      } finally {
        pending.resolve(undefined);
      }
      expect(snapshot.version).toBe(DUMP_FORMAT_VERSION);
      expect(snapshot.executionSemantics).toBe(EXECUTION_SEMANTICS);
      expect(snapshot.sourceHash).toBe(hashSource(source));
      const uninterrupted = await result;
      expect(uninterrupted.ok).toBe(true);
      if (!uninterrupted.ok) throw new Error(uninterrupted.error.message);
      expect(uninterrupted.returnValue).toEqual(expected);
      const resumed = await run(source, {
        budget: new Budget({ maxSteps: 10_000 }),
        bindings: {
          wait:
            capture === "current"
              ? createSandboxClosure({
                  async: true,
                  call: () => createSandboxPromise(Promise.resolve(undefined)),
                  name: "wait"
                })
              : declareHostOperation(async () => undefined, "re-issue")
        },
        snapshot: restore(snapshot, { source })
      });
      expect(resumed.ok).toBe(true);
      if (!resumed.ok) throw new Error(resumed.error.message);
      expect(resumed.returnValue).toEqual(expected);
    }
  );
});

describe("independent host and public boundaries", () => {
  it("rejects current capture while an injected host call is active", async () => {
    const pending = deferred();
    const entered = deferred();
    const result = run("await wait(); return 17;", {
      bindings: {
        wait: declareHostOperation(async () => {
          entered.resolve(undefined);
          await pending.promise;
        }, "re-issue")
      }
    });
    await entered.promise;
    try {
      expect(() => dumpCurrent(result)).toThrow("Sandbox object is already running.");
    } finally {
      pending.resolve(undefined);
    }
    await expect(result).resolves.toMatchObject({ ok: true, returnValue: 17 });
  });

  it.each(["sync", "async"])(
    "copies registered host Error metadata through %s rejection",
    async (mode) => {
      const detail = { attempts: [] as string[] };
      const failure = new TypeError("host retry");
      hostErrorData.set(failure, { code: "HOST", detail });
      const result = await run(
        `
      try { await fail(); } catch (error) {
        error.detail.attempts.push("caught");
        return { name: error.name, message: error.message, code: error.code, attempts: error.detail.attempts, type: error instanceof TypeError };
      }
    `,
        {
          bindings: {
            fail: () => {
              if (mode === "async") return Promise.reject(failure);
              throw failure;
            }
          }
        }
      );
      expect(result).toMatchObject({
        ok: true,
        returnValue: {
          name: "TypeError",
          message: "host retry",
          code: "HOST",
          attempts: ["caught"],
          type: true
        }
      });
      expect(detail.attempts).toEqual([]);
    }
  );

  it.each(["sync", "async"])(
    "normalizes host ordinary records through %s rejection",
    async (mode) => {
      const failure = {
        name: "DomainFailure",
        message: "host retry",
        code: "HOST",
        context: { attempts: [] }
      };
      const result = await run(
        `
      try { await fail(); } catch (error) {
        return { name: error.name, message: error.message, code: error.code, context: error.context, type: error instanceof Error };
      }
    `,
        {
          bindings: {
            fail: () => {
              if (mode === "async") return Promise.reject(failure);
              throw failure;
            }
          }
        }
      );
      expect(result).toMatchObject({
        ok: true,
        returnValue: {
          name: "Error",
          message: "host retry",
          code: undefined,
          context: undefined,
          type: true
        }
      });
      expect(failure.context.attempts).toEqual([]);
    }
  );

  it("keeps copied host return values source-local when thrown after awaiting", async () => {
    const original = {
      name: "DomainFailure",
      message: "retry",
      context: { attempts: [] as string[] }
    };
    const result = await run(
      `
      const reason = await input();
      try { await (async () => { throw reason; })(); } catch (error) {
        error.context.attempts.push("source");
        return { same: error === reason, contextSame: error.context === reason.context, attempts: reason.context.attempts, type: error instanceof Error };
      }
    `,
      { bindings: { input: async () => original } }
    );
    expect(result).toMatchObject({
      ok: true,
      returnValue: { same: true, contextSame: true, attempts: ["source"], type: false }
    });
    expect(original.context.attempts).toEqual([]);
  });

  it.each([
    ['throw { name: "DomainFailure", message: "retry", code: "RETRY" };', "Error", "retry"],
    [
      'await (async () => { throw { name: "TypeError", message: "retry", code: "RETRY" }; })();',
      "TypeError",
      "retry"
    ],
    ['throw new TypeError("retry");', "TypeError", "retry"],
    ['throw "retry";', "Error", "retry"],
    ["throw 42;", "Error", "42"],
    ["throw null;", "Error", "null"],
    ["throw undefined;", "Error", "undefined"],
    ['throw { code: "RETRY" };', "Error", '{"code":"RETRY"}']
  ])("retains public rejection normalization for %s", async (source, name, message) => {
    await expect(run(source)).rejects.toMatchObject({
      name,
      message,
      stack: expect.any(String),
      span: expect.any(Object)
    });
  });

  it("retains public diagnostic and successful return envelopes", async () => {
    await expect(run("return absent;")).resolves.toMatchObject({
      ok: false,
      error: { code: "UNBOUND_IDENTIFIER", name: "ReferenceError" }
    });
    await expect(run("return 17;")).resolves.toMatchObject({ ok: true, returnValue: 17 });
  });
});
