# User Error Rust

Turn a recoverable failure in native-backed tooling into guidance a caller can use. This private Rust package provides the shared `UserError` shape with a message, optional hint, and original cause, plus recognition across bundles.

Use it when invalid input or missing setup should lead to a useful next step. CLI and SDK layers can identify the expected error and choose their presentation without losing the underlying cause.

```mermaid
flowchart LR
    Need["User input or setup prevents an operation"] --> Work["Attach a clear message and recovery hint"]
    Work --> Result["Caller can explain what to fix next"]
```

## What you can do

| Capability                                           | API                                         |
| ---------------------------------------------------- | ------------------------------------------- |
| Recovery guidance and native error causes            | `UserError(message, {hint, cause})`         |
| Cross-bundle recognition                             | `isUserError(error)`                        |
| Rust errors with owned hints and typed source chains | `UserError::new`, `with_hint`, `with_cause` |

## Get started

```ts
import { UserError, isUserError } from "@poe-code/user-error-rust";
const error = new UserError("No API key found.", {
  hint: "Create a key at https://poe.com/api_key",
  cause: new Error("Credential lookup failed")
});
if (isUserError(error)) console.log(error.message, error.hint);
```

## Usage notes

Represent recoverable agent errors in Rust and Node without runtime npm dependencies.
This private additive package preserves the existing `UserError` and `isUserError`
TypeScript APIs and provides a standard Rust error type for future native agents.

The Rust core uses only the standard library. Node supplies its own Error object,
stack trace, arbitrary cause and realm identity. The native taxonomy is loaded once;
construction and classification do not copy messages or causes across Node-API.
Causes remain visible to JavaScript GC, including cycles. Rust errors implement
`std::error::Error`, `Display`, `Send` and `Sync` and release their cause with the owner.
