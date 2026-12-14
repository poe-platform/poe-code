# Human in the Loop

Ask a person to approve an operation before your application continues. Receive an explicit approval or decline, with an optional reason, through a pluggable UI provider.

```mermaid
flowchart LR
    Input["Approval request"] --> Work["Human dialog"]
    Work --> Output["Approved or declined result"]
```

## API

```ts
declare function requestApproval(
  args: ApprovalRequest & { provider: HumanInLoopProvider }
): Promise<ApprovalResult>;

declare function osascriptProvider(options?: OsascriptProviderOptions): HumanInLoopProvider;

declare function mockProvider(
  answer: ApprovalResult | (() => ApprovalResult | Promise<ApprovalResult>)
): HumanInLoopProvider;
```

## Providers

- `osascriptProvider({ title?, binary? })` — macOS native dialog via `display dialog`. Mac only.
- `mockProvider(answer | thunk)` — fixed or scripted answers for tests.

## Configuration Options

- `osascriptProvider({ title?, binary? })`: optional dialog title and `osascript` binary path.
- `mockProvider(answer)`: fixed approval result or callback for tests.
- `requestApproval({ message, approveLabel?, declineLabel?, declineInputPrompt?, provider })`: approval prompt payload and provider.

## Environment Variables

None in v1.

## AppleScript escaping note

Messages and prompts are passed verbatim through the dialog; the provider escapes `"` and `\` for AppleScript string literals. Do not pass user-supplied AppleScript fragments expecting them to execute.

## Example

```ts
import { requestApproval, osascriptProvider } from "@poe-code/agent-human-in-loop";

const result = await requestApproval({
  message: "Run `rm -rf /tmp/foo`?",
  declineInputPrompt: "Why decline?",
  provider: osascriptProvider({ title: "Claude" })
});
```
