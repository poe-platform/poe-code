using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "safe-bash", worker = (
    compatibilityDate = "2025-01-01",
    modules = [
      (name = "shell.mjs", esModule = embed "../../../../out/safe-bash-rust-workerd-test/shell.mjs"),
      (name = "safe_bash_rust.wasm", wasm = embed "../../dist/safe_bash_rust.wasm"),
      (name = "stream-adapter.wasm", wasm = embed "../../dist/stream-adapter.wasm")
    ]
  ))]
);
