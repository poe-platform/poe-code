# Toolcraft Schema Rust

Keep native-backed tool validation in agreement with the schema your clients see. This private Rust implementation supports typed descriptors, JSON Schema compilation, structured issues, and Standard Schema adapters for shared command contracts.

Use it when a tool host must explain invalid input at the right property path or expose the same rules to another schema consumer. The validation and interoperability limits below define the supported schema dialects and host values.

```mermaid
flowchart LR
    Need["One declared input contract"] --> Work["Validate in Rust and produce<br/>structured issues or schemas"]
    Work --> Result["Callers see the same rules the<br/>tool host enforces"]
```

## What you can do

| Capability       | Available behavior                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Types and values | Boolean schemas, JSON types, `const`, `enum`, numeric bounds and multiples                                      |
| Strings          | Unicode scalar length and bounded Unicode-mode patterns, including preserved lone UTF-16 surrogates             |
| Objects          | Properties, required fields, dependencies, property names and additional properties                             |
| Arrays           | Draft-specific tuples, item schemas, contains counts and uniqueness                                             |
| Composition      | `allOf`, `anyOf`, `oneOf`, `not`, conditionals and unevaluated members                                          |
| References       | Resource IDs, local/remote registry pointers, anchors, dynamic/recursive references and draft-7 `$ref` siblings |
| Vocabularies     | Registered metadata controls validation keywords while retaining applicators                                    |
| Formats          | Explicit custom validators, snapshotted registrations, synchronous errors and reentrant validation              |
| Diagnostics      | Structured issue paths, messages, keywords and formatted summaries                                              |
| Host values      | JSON admission with node/depth budgets; default cloning with cycles, sparse arrays and resource identity        |
| DSL validation   | Every descriptor kind, default modes, union selection, host callbacks and structured diagnostics                |
| Builders         | All `S` constructors, tagged and untagged unions, records, JSON constraints and constructor diagnostics         |
| Interoperability | JSON Schema conversion/documents, Standard Schema input/output adapters and native document overrides           |
| Property hints   | Sorted property names, unconditional required flags, resolved annotation copies and candidate validators        |

## Get started

```ts
import { compileJsonSchema, formatIssues } from "toolcraft-schema-rust";

const validate = compileJsonSchema({
  type: "object",
  properties: { message: { type: "string", minLength: 1 } },
  required: ["message"],
  additionalProperties: false
});

const result = validate.validate({ message: "Hello" });
if (!result.ok) console.error(formatIssues(result.issues));
```

## Usage notes

Build typed schemas and validate values with Rust policies and native Node bindings.
The addon ships inside the package with zero external npm runtime dependencies.
The reusable core depends only on the standard library and our JSON primitives.
This private package is an additive implementation checkpoint.

Use `isJsonValue(value, { maxNodes, maxDepth })` to check JSON safety without
executing getters or serialization hooks. Defaults are 10,000 nodes and depth 64;
explicit `Infinity` removes either budget. Repeated references consume the node
budget each time, and ancestor cycles are rejected.

Pass `{ applyDefaults: true }` to `compileJsonSchema` to fill missing values before
validation. Defaults follow references, array items, conditions and dependencies;
alternatives contribute defaults only when the successful result is unambiguous.
The returned value is a copy, leaving the input and stored defaults unchanged.

`projectJsonSchemaProperties(schema, options)` returns sorted property hints from
references, compositions and conditional branches. Each hint contains a name,
an unconditional `required` flag, isolated annotation copies and a `validate`
method. Candidate validation keeps the compiled reference graph and accepts a
value matching any advertised declaration. Validate the complete object to
enforce branch selection and conditional requirements. Graph walking and
annotation reconstruction have bounded work budgets.

Patterns support classes/ranges, alternation, groups, repetition, lookahead,
word boundaries and Unicode general categories using bundled Unicode 17 data.
Pattern compilation, evaluation work and retained matcher states are bounded.
Backreferences, lookbehind, named groups, script properties and most binary
Unicode properties remain pending and fail explicitly at compilation.
Rejected patterns retain their UTF-16 source so the Node adapter can reproduce
the caller engine's `SyntaxError` details. Valid unsupported patterns keep the
native capability diagnostic; pattern matching does not delegate to the host.

Register formats with `compileJsonSchema(schema, { formats: { name: value => boolean } })`.
Only `true` accepts a string; other instance types skip format checks. Callbacks
retain their original exception and may safely reenter validation. Unregistered
formats remain annotations. Registration getters are rejected without being called.
Native callbacks are borrowed only for a synchronous evaluation and are isolated
between worker environments. Rust callers inject validators through `ValidationOptions`.

Full schema compatibility is still in progress.
Compiler support for arbitrary non-JSON host values remains pending. Known
unfinished constraints fail at compilation rather than being silently ignored;
unregistered `format` remains an annotation. Current ingress requires JSON values.
Keep existing applications on `toolcraft-schema` until the full conformance gates
and native distribution checks are complete.
Schema URI resolution covers hierarchical/opaque bases and common Node URL
normalization. Full WHATWG URL and Unicode host/IDNA conformance remain pending.
