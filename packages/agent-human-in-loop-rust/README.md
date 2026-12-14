# Human in the Loop Rust

Ask a person to approve an operation before your application continues. Receive an explicit approval or decline, with an optional reason, through a pluggable UI provider. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Approval request"] --> Work["Human dialog in Rust"]
    Work --> Output["Approved or declined result"]
```

## What you can do

| API                 | Purpose                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `requestApproval`   | Validate a request, call its provider and normalize the result    |
| `osascriptProvider` | Ask for approval in macOS, optionally collecting a decline reason |
| `mockProvider`      | Supply fixed or asynchronous answers for application tests        |

## Get started

```ts
import { requestApproval, osascriptProvider } from "@poe-code/agent-human-in-loop-rust";

const result = await requestApproval({
  provider: osascriptProvider({ title: "Review deployment" }),
  message: "Deploy the reviewed revision?",
  declineInputPrompt: "What needs to change?"
});
```

## Usage notes

Add human approval to an operation using native request/result policies and
compatible Node providers. This private additive package keeps the existing
JavaScript implementation available during migration.

Rust owns normalization, response parsing, script selection and process-error
policy. Node retains process execution, callbacks, getter order, promise timing
and JavaScript string methods, preserving lone UTF-16 surrogates and custom methods.
The package has no npm runtime dependencies. The macOS provider needs `osascript`;
it does not launch a dialog until called. Native platform distribution and broader
Toolcraft replacement qualification remain separate gates.
