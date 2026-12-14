# Media commands

Connect virtual media commands to an application-supplied execution engine. Keep shell arguments, files, streams, and cancellation attached to the invocation while a configured provider performs the media work.

```mermaid
flowchart LR
    Input["Virtual media invocation"] --> Command["Media commands"]
    Command --> Output["Explicit media engine and result"]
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

`runBash({ media })` explicitly replaces portable media commands with the supplied bindings; `replace: false` rejects collisions. Discovery of media inputs is advisory when the filesystem lacks bounded reads. Remote services and their resource limits remain explicit through `createRemoteMediaCommands`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
