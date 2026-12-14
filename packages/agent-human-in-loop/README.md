# Human in the Loop

Pause an automated workflow at the point where a person needs to decide. Human in the Loop turns an approval request into a structured approval or decline, including an optional reason, so the workflow can respond to the answer directly.

Use the supplied macOS dialog provider for local automation or plug in your own UI. The decision interface stays the same when the presentation changes.

```mermaid
flowchart LR
    Need["Workflow reaches an approval step"] --> Work["Person reviews the operation"]
    Work --> Result["Workflow receives approval or<br/>a decline reason"]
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
