# Media commands

Let a virtual media workflow use the execution service your application already provides. The media command bindings carry shell arguments, files, streams, and cancellation to a supplied engine, so the caller can keep its command workflow while the host chooses where the processing happens.

Use them when an explicit external media engine is the appropriate backend for the job.

```mermaid
flowchart LR
    Input["A media job expressed as shell arguments"] --> Action["Forward invocation context to the supplied engine"]
    Action --> Result["Media results returned to the same workflow"]
```

| Task                | Use                                        |
| ------------------- | ------------------------------------------ |
| Bind commands       | `mediaCommands({ engine })`                |
| Create definitions  | `createMediaCommands({ engine })`          |
| Select one frontend | `createMediaCommand({ engine }, 'ffmpeg')` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { mediaCommands, type MediaCommandsOptions } from "@poe-platform/safe-bash/commands/media";

// The application supplies and authorizes this engine.
declare const engine: NonNullable<MediaCommandsOptions["engine"]>;
shell.use(mediaCommands({ engine }));
await shell.exec("ffmpeg -i /input.wav /output.wav");
```

## Behavior and limits

The plugin does not connect or start a native process by itself. Registering without an engine is allowed, but execution reports a configuration error. The host engine is trusted code and owns its external execution policy.

`runBash({ media })` explicitly replaces portable media commands with the supplied bindings; `replace: false` rejects collisions. Discovery of media inputs is advisory when the filesystem lacks bounded reads. Remote services and their resource limits remain explicit through `createRemoteMediaCommands`. Use `onInputChannel(channel, context)` to supply a bounded `read(count, signal)` source for an input stream requested during execution. The adapter uploads it alongside stdin and descriptors on one ordered lane, stops reads on exit or cancellation, and leaves the borrowed source open. Seekable channels require retained file callbacks. Its `onControl` handler can answer `Callback` and `CanonicalCallback` with the matching result through `remote.respond()`. Replies remain bound to the active job, operation, and grant; canonical creation requires an explicit `create` grant.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
