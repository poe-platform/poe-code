# SafeJS

Let users or agents express a multi-step workflow as JavaScript while your application chooses the services it can call. SafeJS interprets the script with explicit bindings, host modules, and execution budgets, returning a result or a checkpoint your host can retain.

Use it when a sequence of tool calls needs loops, branching, or intermediate calculations that are awkward to express as separate agent turns. Values can stay inside the script, and resumable checkpoints support workflows that must continue later.

The host controls exposed capabilities and their implementation. Interpreter budgets and checkpoints have documented boundaries; they do not replace resource limits or authorization in the services you provide.

```mermaid
flowchart LR
    Script["Workflow with loops and branching"] --> Run["SafeJS execution"]
    Host["Host grants modules and budgets"] --> Run
    Run --> Result["Result for the application"]
    Run --> Checkpoint["Checkpoint retained by the host"]
    Checkpoint --> Resume["Continue the workflow later"]
    Resume --> Run
```

## Quickstart

Install the public ESM package. Its declared Node.js minimum is 18.18+, but
exact-minimum compatibility has an unresolved weak-symbol failure; see
[runtime limitations](#meaningful-limitations). The quickstart
was checked on Node.js 22.23.2 / ICU 78.2:

```sh
npm install @poe-platform/safe-js
```

Save this as `example.mjs`, then run `node example.mjs`:

```js
import { Budget, run } from "@poe-platform/safe-js";

const result = await run("return prices.map(price => price * 2);", {
  bindings: { prices: [3, 5, 8] },
  budget: new Budget({ maxSteps: 10_000, maxCallDepth: 100 })
});

if (!result.ok) throw result.error;
console.log(result.returnValue);
// [6, 10, 16]
```

`run()` takes source text, not a file path. Success returns `ok`, `returnValue`, `snapshot`, and `stats`. Handle both an `ok: false` result and a rejected promise: parsing, budget exhaustion, cancellation, and some execution failures can reject. Top-level `await` in this example lets rejections reach Node.

`@poe-platform/safe-js/core` exposes `run`, `createRealm`, `defineExtension`, `lint`, `Budget`, and replayable-random helpers for Node.js. In Workers, the `@poe-platform/safe-js` root selects `/workerd`: it exports the portable core API plus `declareHostOperation` without requiring `nodejs_compat`, including the runtime hooks needed by Safe Bash's `nodeCommands()`. The `/core` and `/modules/fs` workspace entries also bundle with the `workerd` or `browser` condition without Node built-ins. Supply a `@poe-platform/safe-fs/core` adapter for filesystem capabilities; `createRootedSourceResolver(root, adapter)` grants source imports through a native FUSE adapter and retains the granted directory until disposal. The caller owns the returned resolver: use `try/finally` and `await resolver.dispose()` after its last execution. Injected resolvers are borrowed by realms and `run`; factory-owned resolvers in `run({sourceRoot})` and the CLI are disposed automatically. Default host source roots use native Linux directory handles; unsupported hosts fail closed. Cancellation returns promptly even if a backend ignores its signal; the disposal promise waits for that outstanding work before releasing its handles. Backends without retained directory authority reject with `ENOTSUP` instead of falling back to pathname-based authorization. File snapshots, migrations, harnesses, and file-running helpers also accept an `adapter`. The root export selects the portable API under `workerd`, `worker`, and `browser` conditions. `makeEnvModule` uses explicit allowed values when supplied and returns `undefined` for missing host variables; `makeLogModule` writes JSON records through `console.log` when writable stdout is unavailable. The shared filesystem lives in `@poe-platform/safe-fs`, with a portable `/core` entry. Existing `@poe-platform/safe-js/fs`, `/fs/core`, and `/fs/node` imports re-export it. Legacy `poe-code/safe-js` imports remain available through the CLI package but use a separate runtime; keep factories and errors within one import family.

## Supported features

- **JavaScript control flow:** functions and closures, strict tail calls with bounded call depth, classes, async/await, loops, destructuring, spread, templates, exceptions, and synchronous and asynchronous generators.
- **Guest function objects:** own properties on functions and arrows; ordinary constructors with shared prototypes, inherited methods and `instanceof`. `Object.create`, `getPrototypeOf`, `setPrototypeOf`, own-property inspection, and data descriptors work on ordinary sandbox records.
- **Data processing:** arrays, objects, strings, numbers, BigInt, Symbol, JSON, Math, Date, Map, Set, WeakMap, WeakSet, typed arrays, ArrayBuffer/DataView, UTF-8 TextEncoder, promises, Intl APIs, and budgeted regular expressions.
- **Language and object APIs:** guest `eval`, `Function` and async/generator function constructors, `Proxy`, `Reflect`, property descriptors, accessors, and prototype mutation. Dynamically generated code executes inside the interpreter with its existing capabilities and budgets.
- **Additional built-ins:** all eight Temporal types and `Temporal.Now`, iterator helpers including `chunks` and `windows`, disposable stacks, `WeakRef`, `FinalizationRegistry`, `SharedArrayBuffer`, and `Atomics`. Availability does not imply complete conformance or portable recovery; see the limitations below.
- **Explicit capabilities:** static imports and dynamic `import()` resolve against host-supplied modules, not arbitrary npm packages or files. JSON modules use `with { type: "json" }` and export one mutable default value whose identity survives checkpoints. Text modules use `with { type: "text" }` and export the source string without executing it. Both retain their loaded contents across checkpoints. Dynamic imports use the realm’s `sourceResolver` in default evaluations, classic scripts, and modules, retaining the original referrer across checkpoints. A custom `sourceResolver` receives import attributes and returns `{ id, source, type: "json" }` or `{ id, source, type: "text" }`, using distinct IDs for distinct module types; the rooted file resolver recognizes `.json` files and accepts text requests for any file. Optional helpers cover agents, MCP tools, files, environment reads, time, logging, and metrics.
- **Persistent realms:** keep guest state across evaluations; register trusted extensions with explicit grants, live host objects, revocable callbacks, and ordered cleanup.
- **Execution controls:** step, call-depth, string, array, and retained-data budgets; an absolute deadline; host cancellation; console and telemetry sinks.
- **Checkpoints:** capture execution state, restore compatible source, and reconcile pending host operations. Changed programs can use explicit continuation migration.
- **Authoring tools:** lint diagnostics and fixes, source-positioned errors, Markdown harnesses, and paired Markdown/script files. `run()` does not lint automatically; harness runners do.

```js
const result = await run(
  `
  function Counter(value) { this.value = value; }
  Counter.label = "counter";
  Counter.prototype.read = function () { return this.value; };
  const counter = new Counter(7);
  return [Counter.label, counter.read(), counter instanceof Counter];
`,
  { budget: new Budget({ maxSteps: 10_000 }) }
);
// result.returnValue: ["counter", 7, true]
```

```js
const result = await run(`
  const inspect = ({}).toString;
  return [inspect.call([]), inspect.call(new Date(0)),
    Object.getPrototypeOf({}) === Object.prototype];
`);
// result.returnValue: ["[object Array]", "[object Date]", true]
```

| Operation      | Supported                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Construction   | Current time, epoch milliseconds, strings, another Date, or calendar components; `Date()` returns a time string.                                                               |
| Static methods | `now`, `parse`, `UTC`.                                                                                                                                                         |
| Reading        | `getTime`, `valueOf`, `getTimezoneOffset`; local and UTC getters for full year, month, date, day, hours, minutes, seconds and milliseconds.                                    |
| Mutation       | `setTime`; local and UTC setters for full year, month, date, hours, minutes, seconds and milliseconds. Overflow and invalid dates follow Date semantics.                       |
| Formatting     | `toISOString`, `toJSON`, `toString`, `toUTCString`, `toDateString`, `toTimeString`. Invalid dates stringify as `Invalid Date`, become JSON `null`, and throw on `toISOString`. |

```js
const result = await run("return [Date.now(), new Date().toISOString()];", {
  clock: { now: () => 0, snapshot: () => undefined }
});
```

## Add a host capability

Expose a small module rather than an entire application client:

```js
import { Budget, lint, run } from "@poe-platform/safe-js";

const source = `
  import { lookup } from "catalog";
  const item = await lookup("pencil");
  return item.price;
`;

const diagnostics = lint(source, { modules: { catalog: ["lookup"] } });
if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
  throw new Error(JSON.stringify(diagnostics));
}

const result = await run(source, {
  modules: {
    catalog: {
      lookup: async (name) => {
        if (name !== "pencil") throw new Error("Unknown item");
        return { price: 2 };
      }
    }
  },
  budget: new Budget({ maxSteps: 10_000, maxCallDepth: 100 })
});

if (!result.ok) throw result.error;
console.log(result.returnValue);
// 2
```

The lint registry describes exports; the runtime registry supplies their values. Both accept records or Maps. Module names are host-defined identifiers, not file paths or npm packages. Validate arguments and enforce permissions inside each host operation. Adding a function does not make its effects safe to replay.

Dynamic `import()` processes enumerable string-keyed attributes using
normal property reflection, including Proxy traps and getter-driven changes.
Attribute-processing errors reject the import promise. Nonempty import
attributes are unsupported by the registered-module host and are rejected.

## Keep state between evaluations

```js
import { Budget, createRealm } from "@poe-platform/safe-js/core";

const realm = createRealm({ budget: new Budget({ maxSteps: 10_000 }) });
try {
  await realm.evaluate("let total = 1;");
  const result = await realm.evaluate("return ++total;");
  if (!result.ok) throw new Error(result.error.message);
  console.log(result.returnValue);
} finally {
  await realm.close();
}
```

This prints `2`. Evaluations share declarations, closures and object identity without rerunning earlier source. Budgets are cumulative. `evaluate(source, { filename? })` returns `ok`, `returnValue` or `error`, and `stats`; it can also reject. Concurrent evaluations are rejected. Deferred callbacks can run while guest code awaits their result; overlapping invocation of the same callback is rejected. Close cancels pending work, revokes capabilities and awaits cleanup; repeated close does not rerun cleanup. Unhandled execution failures also close the realm.

When a budget runs out while copying bindings, import metadata, host-module exports, entry-point arguments, or successful host-call results, `dump(..., { onFailure: "checkpoint" })` retains completed reads and the active copy. Completed synchronous and asynchronous host calls retain their pending result without calling the operation again. For object, function, or Symbol inputs, supply `hostInputIdentity: { id(value), resolve(id) }` to `run()` or `createRealm()`: IDs must be nonempty strings, distinct for distinct inputs, and stable across processes. On restoration, the resolver reconnects native objects; already copied guest values stay as saved. This preserves `===` when a later binding returns an earlier object without rereading completed getters. It does not merge objects from separate input copies. Module copying retains observed exports and namespace identity during initial imports, later imports, and realm execution. Entry arguments retain their collected values and partially copied elements across repeated restores. For a partial native `Map` or `Set` copy, IDs also cover the active native iterator. The host resolver must reconnect a matching iterator at its saved position on each restoration; the checkpoint retains the pending entry and completed guest copies. This preserves live additions and deletions during later input reads. The same resolver reconnects native Symbols before restoring guest values and property keys, preserving identity when later host reads return those Symbols. Return a Symbol with the saved description; well-known Symbols need no resolver. For a live buffer exposed with `createArrayBufferReference()`, assign the opaque reference a stable ID and resolve it to a reference created in the replacement realm. The replacement must contain a fixed, attached buffer with the saved byte length. Restored views use its current bytes, preserve their aliases and guest properties, and do not repeat completed reads. A saved detached buffer requires an empty replacement; restoration detaches it after rebuilding its views. Releasing the original handle does not turn existing guest views into copied storage. SharedArrayBuffer references reconnect current shared storage through the same handle and resolver. Guest clones keep distinct wrapper identities while sharing that storage. A growable replacement must have the saved maximum capacity and must be at least as long as at the checkpoint. Supply replacements with the same backing relationships when separately identified native wrappers share memory. Pending atomic waits reconnect without restoring old bytes or inventing a notification. Coordinate external writers during restoration; a race while registering a restored wait is rejected. Constructor handles from `createHostConstructor()` also use stable IDs. Resolve each to a constructor created in the replacement realm with the same constants and native instance-check availability. Saved constructor/prototype aliases, guest properties, and `Symbol.hasInstance` functions survive; later construction and native brand checks use the replacement implementation. Completed construction does not run again.

Save an idle realm with `JSON.parse(await dump(realm))`, then pass that snapshot to `createRealm({ snapshot })`. For an active evaluation, first `await realm.pause()` and capture the snapshot; call `realm.resume()` to continue the original. A restored realm finishes its saved evaluation before starting the next one, including source-module dependency traversal. After budget exhaustion or cancellation, use `dump(realm, { onFailure: "checkpoint" })` to recover its last available checkpoint in a new realm with a fresh budget or signal. If a smaller budget prevents restoring an existing checkpoint, `dump(..., { onFailure: "checkpoint" })` retains that original checkpoint for a retry with a larger budget, including runs with extensions or builtin overrides. Pending dynamic imports also resume from their saved module frames. Import `dump` from the same `/core` entry. Declarations, closures, module instances, guest promises, generators, intrinsic mutations and random state survive without repeating earlier evaluations. Supply host modules, source resolvers and a restorable clock again when used. The saved `classicScripts` mode must stay the same; new caller bindings are accepted, and conflicting saved bindings are rejected. Pending data-only host operations can resume when declared with `declareHostOperation` or a registered module recovery policy. Supply those operations again under the same binding or module names; use `hostCallResumeProvider` to reconcile effectful operations. Callbacks owned by a pending declared operation retain completed outcomes or suspended guest promises across checkpoints, including shared buffers and views first exported by a callback. Restored operations receive the saved callback result with its checkpointed shared bytes; completed callbacks do not run again. Arguments retained with `retainGuestArguments` by a pending declared operation also preserve guest identity and mutations across restoration; ordinary copied arguments keep their call-time values. Supply the same retention declaration when reconnecting the operation. For callbacks or references kept after an operation finishes, supply its synchronous `onReplay(args, outcome)` hook through `declareHostOperation`. The hook reconnects host registrations using the restored handles and saved outcome; completed operations and callback bodies do not run again. Supply the same hook and argument-retention declaration on restoration. Waiting async callback continuations survive too. Without this explicit recovery hook, release retained handles before taking an idle snapshot. Live host objects use `hostInputIdentity` too: identify the handles returned by `context.createHostObject`, and resolve each ID to a host object owned by the new realm. Snapshots retain guest aliases, added properties, prototypes and method identities without reading native properties. The replacement object supplies current native state and access guards; declare pending methods with `declareHostOperation` and preserve their names and expando support. Callbacks and references captured outside declared operations still require further recovery support. Direct calls, tagged calls, ordinary function constructors, and explicit class constructor bodies invoked from top-level code retain their active callers and local variables when paused inside function bodies, including nested calls and explicit parent constructor bodies reached through `super(...)`. Class construction also retains `newTarget.prototype` getters and Proxy traps before the constructor body starts. `Map`, `Set`, `WeakMap`, and `WeakSet` construction retain prototype and adder lookup, iterator progress, entry reads, and cleanup across checkpoints. `WeakRef` and `FinalizationRegistry` construction also retain prototype lookup across checkpoints. `FinalizationRegistry.unregister` also makes progress across small step-budget slices. `structuredClone` retains transfer-list traversal, getter and Error-message conversion progress, copied aliases, and pending buffer transfers across checkpoints. `TextEncoder` also resumes constructor prototype lookup, string conversion, and encoding without repeating completed hooks; `encodeInto` checks its budget before writing destination bytes. `Uint8Array.fromHex`, `toHex`, and `setFromHex` retain their byte position and pending output across budget checkpoints, including partial writes before invalid hex input. Their Base64 counterparts also retain option getters, partial input chunks, whitespace and padding progress, and pending encoded output. `Temporal.Duration.total` and `round` preserve unit and rounding option conversions and `relativeTo` property reads, including calendar and time-zone fields, across checkpoints. `Temporal.Duration.compare` also retains completed argument getters and conversions before reading its relative date. Duration `add` and `subtract` retain argument reads, conversions, and the computed result through budget recovery. PlainYearMonth, PlainDateTime, and ZonedDateTime arithmetic also retain overflow-option reads and conversions. PlainYearMonth, PlainDateTime, and ZonedDateTime differences retain input getters and rounding-option conversions; comparisons preserve completed operand reads. PlainMonthDay equality also retains completed input reads and conversions; its formatting retains calendar-display options and pending output. PlainYearMonth and PlainMonthDay `toPlainDate` conversions retain day/year getters, era and numeric conversions, and the pending date. Its `toString` and `toJSON` retain calendar-display conversion and pending text through output-limit recovery. Promise construction retains prototype lookup, executor progress, and the original resolver identities, including pauses after settlement. `Promise.resolve` and direct resolver calls retain constructor lookup, custom capability creation, and `then` getters without repeating completed calls. Promise callbacks also retain supported native operations such as `Object.keys`, array joins, and iterator consumers. Direct and indirect guest `eval` calls also retain their active lexical scopes and statement completion values through these checkpoints. Async functions retain their parameters and body frames across pauses before and after `await`, including concise arrow bodies; restoring continues without repeating completed effects. Direct generator `next()`, `return()` and `throw()` calls also retain the executing body and caller across pauses, including pending `finally` completions; async generators preserve queued requests and pauses before and after `await`. Function and generator bodies invoked through `.call`, `.apply`, `Reflect.apply`, or a bound function called as `bound(...)` resume from the resolved target invocation without repeating completed argument preparation. Pauses inside iterator factory methods and ordinary iterator-method or `next` getters also resume without repeating completed lookup or factory work, including a completed async-to-sync fallback and getters that replace themselves. The same caller frames preserve `for-of` and `for-await-of` loops paused while their `next()` or cleanup `return()` operation executes a guest method or generator body. Cleanup checkpoints retain the pending completion and the already-read `return` method, including pauses inside ordinary cleanup method getters. Array destructuring also retains iterator calls, result objects and getter positions, assignment references, partially collected rest values, and pending cleanup across pauses, including destructuring in function parameters. Array and argument spreads retain their cached iterator, values already collected, and caller when paused inside a guest `next()` method or generator body, including constructor and `super(...)` arguments. Suspended generators retain their current state without accumulating values consumed by earlier yields. Synchronous and asynchronous `yield*` delegation also retains calls to guest iterator methods, including sent values and the already-read `return` or `throw` method. Loops, spreads, destructuring and delegation retain ordinary `done` and `value` getter calls and the result object across checkpoints, including getters that delete themselves and reads performed by the async-from-sync iterator adapter. Proxy result `get` traps also retain their active calls and target, preserving the property checks after the trap returns, even if it deletes itself or revokes its Proxy. When a Proxy forwards to an ordinary getter, that getter retains its receiver and call frame too. The adapter also retains cleanup after synchronous iterator failures, preserving the original exception while a cleanup getter or method finishes. Dynamic imports retain specifier coercion, options and attribute getter calls, proxy enumeration, and their pending result promise across pauses without repeating completed hooks. Pauses inside execution that cannot yet be captured report `SnapshotNotReadyError`. Runs with extensions also support `dump(runPromise)` and `run(source, { snapshot, extensions })`; supply the same source and extension capabilities again. Ordinary caller functions in these runs use the same default recovery policy as plain `run()`, including when `builtinOverrides` is supplied. These runs preserve completed results and resume pending frames without repeating guest code. Extension runs also accept `entryPointArgs` for the default exported function and preserve those arguments across recovery. Reconnect pending Promise arguments with `hostCallResumeProvider`. Use `snapshotBackend` or `snapshotPath` with `snapshotIntervalMs` to save periodic extension-run checkpoints through the same storage backend.

For scripts whose completion value is unused, call `evaluate(source, { discardResult: true })`. A successful result omits `returnValue`, so guest values with custom prototypes can remain inside the realm without crossing the data-copy boundary. Effects, resource limits and error handling still apply. `realm.supportsDiscardResult` is an immutable `true` marker for adapters that support older SDK versions.

Execution gives host timers and cancellation turns between guest nodes after elapsed host time as well as interpreter work. This preserves guest job ownership and resource checks. A synchronous native call or an individual data scan can still delay delivery; cancellation is cooperative.

```js
import { createRealm, defineExtension } from "@poe-platform/safe-js/core";

const counter = defineExtension({
  manifest: {
    version: 1,
    name: "counter",
    capabilities: ["counter-state"],
    globals: ["counter"]
  },
  setup(context) {
    let value = 0;
    return {
      globals: {
        counter: context.createHostObject({
          properties: { value: { get: () => value } },
          methods: { increment: () => ++value }
        })
      }
    };
  }
});

const realm = createRealm({ extensions: [counter], grants: ["counter-state"] });
try {
  await realm.evaluate("counter.increment();");
  console.log((await realm.evaluate("return counter.value;")).returnValue);
} finally {
  await realm.close();
}
```

```js
const browser = defineExtension({
  manifest: { version: 1, name: "browser", globals: ["console", "window", "self"] },
  setup(context) {
    const console = context.createHostObject({
      methods: {
        log: (...args) => journal.log(...args),
        warn: (...args) => journal.warn(...args)
      }
    });
    const window = context.createHostObject({
      properties: {
        console: { get: () => console }
      }
    });
    return { globals: { console, window, self: window } };
  }
});
const realm = createRealm({
  extensions: [browser],
  builtinOverrides: { console: "browser" }
});
```

```js
const collection = context.createHostObject({
  indexed: {
    length: () => elements.length,
    get: (index) => elements[index],
    maxLength: 4096
  }
});
```

```js
const named = {
  keys: () => [...attributes.keys()],
  get: (name) => attributes.get(name),
  maxKeys: 256,
  maxKeyCodeUnits: 8192,
  enumerable: false
};
const attributesObject = context.createHostObject({ named });
```

```js
const storage = context.createHostObject({
  named: {
    keys: () => [...values.keys()],
    get: (name) => values.get(name),
    set: (name, value) => {
      values.set(name, value);
    },
    delete: (name) => values.delete(name),
    maxKeys: 256,
    maxKeyCodeUnits: 8192
  }
});
```

`createRealm(options?)` accepts `bindings`, `modules`, `budget`, `clock`, `signal`, `sink` and `randomSeed` as described below, plus:

## Meaningful limitations

- **Compatibility is still being qualified.** SafeJS targets the [current ECMAScript specification](https://tc39.es/ecma262/). The default `run()` body uses strict grammar, with top-level `await`, `return`, and registered host imports. Execution and restore apply the same grammar checks. String pattern methods consult symbol hooks on objects; primitive patterns follow the built-in string or regular-expression operation. Broad syntax and built-in support includes guest `eval`, dynamic functions, and Proxy/Reflect, but their complete ECMAScript behavior is not proven. Some exposed APIs are explicitly tracked newer APIs; their presence is not a claim of support for an entire language edition. Lint success is not a runtime compatibility guarantee.
- **The host environment is explicit.** There is no ambient DOM, general Node API, or automatic multi-file/npm resolution. Imports resolve against registered host modules. Runner module/agent paths and optional source-module loading do not grant arbitrary host authority or establish completed required-mode qualification.
- **Temporal and Intl have portability gaps.** All eight Temporal types have runtime adapters and checkpoint support. Chinese and Dangi arithmetic and formatting share packaged calendar data, including at Temporal's date limits. Other calendar conversions, cross-realm behavior, and host-copy edge cases remain under qualification. Arbitrary foreign host Temporal subclasses are not generally supported. Locale output uses packaged CLDR data where needed and can differ from host ICU, including plural selection at compact or scientific notation boundaries and in ranges.
- **Host copying has a defined boundary.** Default native Promise copying omits user-symbol properties alongside host metadata; explicit symbol admission has separate tested controls. Live objects and callbacks require explicit realm capabilities; arbitrary host objects and cross-realm closures are not transparently portable.
- **Weak references depend on reachability and the host runtime.** WeakMap/WeakSet, WeakRef, and FinalizationRegistry are available. Checkpoints retain strongly reachable targets and targets kept alive by the current JavaScript job. Resuming a paused job preserves them until the next real job boundary. Other weak-only targets are omitted; garbage-collection timing stays nondeterministic. Weak-symbol support varies across older Node 18 versions. Low-level finalization restoration requires an execution owner for cleanup and error reporting.
- **Shared memory has recovery limits.** SharedArrayBuffer, integer Atomics operations, and `waitAsync`/`notify` are implemented. Synchronous `Atomics.wait` cannot block the host event-loop agent. Ordinary admitted shared buffers retain partial input copies and backing aliases, including views copied after restoration; recovery uses the saved bytes. Explicit `createArrayBufferReference()` handles with `hostInputIdentity` reconnect the host's current shared storage instead. Arbitrary concurrent shared-memory recovery, intermediate asynchronous host writes, and deterministic timeout replay remain unqualified. Pending waits resume from their saved state; low-level callers activate them with `await restored.activateAtomicWaits()`.
- **Regular expressions are bounded.** The guest engine supports `d`, `g`, `i`, `m`, `s`, `u`, `v`, and `y`, including lookaround, backreferences, named groups, and Unicode property escapes. Compilation and matching enforce limits; complete RegExp conformance is not established.
- **Budgets are not hard resource isolation.** Limits govern interpreter work, not arbitrary host functions or total process memory. `stringLength` checks new string admissions, including pending output and newly supplied host inputs. Checkpoint restoration, awaiting, and Promise resolution preserve existing strings; `dataSize` still bounds restored memory. Deadlines are cooperative; cancellation cannot forcibly stop a blocking host call or undo its effects. Add host-operation timeouts and external isolation where required.
- **Recovery is not exactly-once delivery.** New `run()` checkpoints resume saved guest frames without repeating completed guest statements. Source-module checkpoints also retain live exports, dependency order, and pending imports; already loaded sources need no resolver call on restore. Initial compilation and module loading retain admitted source and preparation progress across step-budget checkpoints. Supply the resolver or source root again for unresolved and future imports. Checkpoints taken after an uncaught guest exception retain its completed frame. Step exhaustion at supported execution boundaries retains the current frame and completed effects, including loops, calls, class initialization, and represented promise and property operations. A string-limit failure at a literal retains its position, including inside function calls and callbacks. A retained-data failure at a completed AST node saves its result and binding reference, so restoration does not repeat that node. Compilation and native operations without saved progress still have recovery gaps; earlier formats and other failure checkpoints can still use replay. Pending host operations can be reissued or require external reconciliation. Reconciled results and later settlements of their nested host Promises use the resumed execution’s input limits. Reissued operations receive the shared-memory contents saved at the checkpoint; use `read-side-effect` with a reconciler when writes must not repeat. The reconciler receives the restored call arguments in `context.arguments`, with the original argument aliases and checkpointed shared storage. Use these buffers and views to apply externally recorded writes or growth before returning the recovery proof. Ordinary argument objects remain copies; mutating them does not change guest objects. The host must coordinate concurrent writes and determine which effects occurred after the checkpoint. Opaque host handles and native operations without saved continuations are not portable checkpoint state. `map`, `filter`, `take`, `drop`, `flatMap`, `chunks`, `windows`, `Iterator.concat`, `Iterator.zip`, and `Iterator.zipKeyed` preserve construction, iteration, callbacks, and cleanup across checkpoints. Array `keys`, `values`, and `entries` iterators retain length conversions and element getters. Value reads such as `object[key]` retain key conversions, getters, and Proxy traps. Property assignments retain the evaluated right-hand side while key conversions, setters, or Proxy writes run. Unary numeric, arithmetic, relational, and loose-equality expressions preserve conversion progress. Compound assignments preserve their target and conversion progress too. Update expressions preserve their captured target, conversion progress, and prefix or postfix result through writes. Object enumeration, descriptor reads, prototype operations, `preventExtensions`, `defineProperty`, `Reflect.set`, and `Reflect.deleteProperty` also retain callback progress. Keep compatible source for ordinary restore or explicitly migrate. Checkpoints can contain input data and host results: store them as sensitive data.
- **Filesystem access is a grant, not an OS sandbox.** The helper is a subset of `node:fs/promises`, with text-oriented results and no file handles, streams, or Buffer API. The native adapter enforces a retained root and follows shared FUSE traversal rules. Prefer narrow host operations when a script only needs a few files.

## Integration notes

SafeJS runs substantial modern JavaScript, including classes, async functions and
generators, guest `eval`, dynamic function constructors, and a broad set of
built-ins. It is suitable for capability-controlled scripts and agent workflows.
Complete ECMAScript conformance has not been established; see
[runtime limitations](#meaningful-limitations) and [meaningful limitations](#meaningful-limitations).

Worker hosts must supply trusted data, native built-ins, callbacks, and ordinary native Promises. Do not pass untrusted host Proxies or Promise constructor/species accessors into the interpreter: portable proxy checks recognize interpreter-tracked proxies, and native Promise probes may consult constructor/species properties. Guest code remains interpreted; this host contract does not make arbitrary native JavaScript a sandboxed input.
