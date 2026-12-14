# Poe Authentication for OpenCode

Use your Poe account from OpenCode's normal provider-login flow. This plugin adds browser authorization and manual API-key entry, so a user can connect Poe without building a separate authentication step around the agent.

Install it in OpenCode, choose the Poe provider, and select the login method that fits your environment. The plugin supplies authentication; OpenCode continues to own the provider experience.

```mermaid
flowchart LR
    Need["User selects Poe in OpenCode"] --> Work["Choose browser login or enter an API key"]
    Work --> Result["Continue with an authenticated Poe provider"]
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
