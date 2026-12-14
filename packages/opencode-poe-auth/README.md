# Poe Authentication for OpenCode

Connect OpenCode to Poe using a browser login or a manually entered API key. The plugin supplies the Poe authentication methods to OpenCode's existing provider flow.

```mermaid
flowchart LR
    Input["OpenCode login"] --> Work["Poe OAuth or API key"]
    Work --> Output["Authenticated Poe provider"]
```

## Usage

Register the plugin with OpenCode:

```ts
import { PoeAuthPlugin } from "opencode-poe-auth";

const INTERNAL_PLUGINS = [PoeAuthPlugin];
```

The plugin registers the `poe` auth provider and exposes two auth methods:

- `Login with Poe (browser)`
- `Manually enter API Key`

## Install

```bash
npm install opencode-poe-auth
```

## Configuration Options

This package does not expose any plugin-specific config options.
