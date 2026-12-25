import type { CommandDefinition } from "safe-bash-contracts";
import type { NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createTransferCommand } from "safe-bash-network-engine/transfer";
import { parseCurlInput } from "./input.js";
export { createTransferCommand } from "safe-bash-network-engine/transfer";

export function createCurlCommand(options: NetworkCommandsOptions = {}): CommandDefinition {
  return createTransferCommand(options, {
    name: "curl",
    help: `Usage: curl [options] HTTP(S) URL\n\n -X, --request METHOD       Set the request method\n -H, --header HEADER        Add a request header\n -d, --data DATA            Send request data\n -L, --location             Follow permitted redirects\n     --noproxy '*'          Require an explicitly direct transport\n -o, --output VFSFILE       Save the response in a virtual file\n -O, --remote-name          Use the URL filename\n -J, --remote-header-name   Use the response filename with -O\n -D, --dump-header VFSFILE  Save response headers\n -w, --write-out FORMAT     Print transfer values, %{json}, %header{name}\n     --trace VFSFILE        Write a hex trace (- stdout, % stderr)\n     --trace-ascii VFSFILE  Write a text trace\n     --trace-time          Add trace timestamps\n -#, --progress-bar        Display download progress\n     --no-progress-meter   Disable progress output\n -s, --silent              Suppress progress and errors\n -S, --show-error          Show errors with --silent\n -h, --help                Show this virtual curl documentation\n -M, --manual              Show this documentation and exit\n     --no-manual           Continue without requesting documentation\n -V, --version             Show version and transport information\n\nHTTP(S) only; requests require explicit host authorization at every redirect.\nDefault: Node HTTP on Bun; Fetch elsewhere. Hosts may supply a custom transport.\n--noproxy '*' requires a host transport marked direct: true; it never changes routing.\nDefault Fetch cannot guarantee direct routing. An empty --noproxy value clears the request.\nNo host lists or proxy discovery.\nAll file paths, including @FILE inputs and config files, use the virtual filesystem.\nNo native curl or host files are used. FTP, SFTP and FILE are unsupported.\nTLS overrides require explicit transport capabilities; Fetch cannot supply them.\nSocket details and DNS/connect/TLS timings may be unavailable.\nTransfer, buffer, output and time host limits still apply.\nHelp and manual need no URL or authorization and stop at the option.\n`,
    version: "virtual-bash curl 0.0\nProtocols: http https\nTransport: Node HTTP on Bun; Fetch elsewhere; host-supplied transports supported\nFeatures: virtual files, redirects, retries, write-out, trace\n",
    parse: parseCurlInput,
    status: code => code,
  });
}
