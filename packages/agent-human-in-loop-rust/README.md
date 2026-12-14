# Human in the Loop Rust

Put a person's decision into a native automation flow as a result the application can act on. These private Rust bindings validate an approval request, invoke a UI provider, and return an approval or decline with an optional reason.

Use the macOS provider for a local confirmation dialog or inject a provider for your host. The calling workflow can branch on the answer without parsing dialog text or coupling its logic to the UI.

```mermaid
flowchart LR
    Need["An operation needs a human decision"] --> Work["Present the request through your UI provider"]
    Work --> Result["Continue or decline using a<br/>structured answer"]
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
