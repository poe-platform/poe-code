# Connect shell media tools to native execution

Connect a virtual media workflow to a native service that can do the processing. This engine bridges FFmpeg, ffprobe, and ImageMagick arguments and shell streams to an explicitly configured, authenticated execution binding.

Use it when those commands need native media capabilities. Argument parsing and likely input discovery are shared here, so each command adapter does not need its own service-connection machinery.

```mermaid
flowchart LR
    A["Virtual command and resource grants"]
    B["Authenticated remote media execution"]
    C["Streamed output and live file effects"]
    A --> B --> C
```

- FFmpeg/ffprobe and ImageMagick command frontends.
- Advisory input and resource discovery.
- Streaming transfers, progress events, and cancellation.
- Explicit namespace rights and pinned native build identity.
- Node-only server APIs for hosts that deploy the service.

## Use it

Configure the remote service in the application that owns the shell:

```ts
import { createRemoteMediaCommands } from "poe-code/safe-bash/commands/media";

// remoteSettings supplies service, authToken, buildDigest, and a resource binding.
// Add grants and descriptor bindings when the job needs virtual files.
shell.use(createRemoteMediaCommands(remoteSettings));
const result = await shell.exec("ffprobe -version");
```

The portable engine is exposed as `poe-code/media`; Node server APIs are under `poe-code/media/server`. This workspace is not a separately installed npm product.

## Behavior and limits

The host must supply an authenticated HTTPS service, admitted namespace, native isolation, and filesystem mediation. An HTTP connection alone does not expose virtual files remotely. Discovery is advisory; original arguments and native execution remain authoritative, including late dependencies and partial effects. No virtual command starts a local native process as fallback. Set limits for arguments, transfers, resource discovery, and native jobs.

See [remote execution](../remote-execution/README.md) and [media commands](../safe-bash-command-media/README.md).
