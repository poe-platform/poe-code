import type { CommandDefinition } from "safe-bash-contracts";
import type { NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createTransferCommand } from "safe-bash-network-engine/transfer";
import { parseCurlInput } from "./input.js";
export { createTransferCommand } from "safe-bash-network-engine/transfer";

export function createCurlCommand(options: NetworkCommandsOptions = {}): CommandDefinition {
  return createTransferCommand(options, {
    name: "curl",
    help: `Usage: curl [options] HTTP(S) URL\n\n -X, --request METHOD       Set the request method\n -H, --header HEADER        Add a request header\n -d, --data DATA            Send request data\n -L, --location             Follow permitted redirects\n -o, --output VFSFILE       Save the response in a virtual file\n -O, --remote-name          Use the URL filename\n -J, --remote-header-name   Use the response filename with -O\n -D, --dump-header VFSFILE  Save response headers\n -w, --write-out FORMAT     Print transfer values, %{json}, %header{name}\n     --trace VFSFILE        Write a hex trace (- stdout, % stderr)\n     --trace-ascii VFSFILE  Write a text trace\n     --trace-time          Add trace timestamps\n -#, --progress-bar        Display download progress\n     --no-progress-meter   Disable progress output\n -s, --silent              Suppress progress and errors\n -S, --show-error          Show errors with --silent\n\nHTTP(S) only; explicit host authorization and host limits apply.\n`,
    version: "virtual-bash curl 0.0\nProtocols: http https\nTransport: Fetch by default; host-supplied transports supported\nFeatures: virtual files, redirects, retries, write-out, trace\n",
    parse: parseCurlInput,
    status: code => code,
  });
}
