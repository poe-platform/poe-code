//! Native host for the same CPython/WASI binary as the Python command package.
//! All guest paths resolve through Fuse. No host filesystem or process is exposed.
use super::wasi;

use crate::budget::ExecutionBudget;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use wasmi::{Config, Engine, ExternType, Linker, Module, Store, TypedResumableCall};

fn interpreter() -> Result<&'static Module, String> {
    static MODULE: OnceLock<Result<Module, String>> = OnceLock::new();
    MODULE
        .get_or_init(|| {
            let mut config = Config::default();
            config.consume_fuel(true);
            Module::new(
                &Engine::new(&config),
                include_bytes!("../../vendor/python/python.wasm").as_slice(),
            )
            .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub(crate) fn execute(
    command: &str,
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
    budget.check_cancelled()?;
    let started = Instant::now();
    let module = interpreter()?;
    budget.check_cancelled()?;
    let argv = [
        command,
        "-c",
        include_str!("python/launch.py"),
        cwd,
        command,
    ]
    .into_iter()
    .chain(args.iter().map(String::as_str))
    .map(str::to_owned)
    .collect();
    let mut host = wasi::Host::new(fs, budget, stdin, argv)?;
    host.env = env
        .iter()
        .filter(|(key, _)| crate::shell::is_exported_scalar(env, key))
        .map(|(key, value)| format!("{key}={value}").into_bytes())
        .collect();
    host.env.push(b"PYTHONIOENCODING=utf-8".to_vec());
    host.allocations
        .reserve(host.env.iter().map(Vec::len).sum())?;
    let mut store = Store::new(module.engine(), host);
    store.limiter(|host| host);
    let mut linker = Linker::<wasi::Host<'_>>::new(module.engine());
    for import in module.imports() {
        let ExternType::Func(ty) = import.ty() else {
            return Err("Unsupported Python import".into());
        };
        if import.module() != "wasi_snapshot_preview1" {
            return Err("Unsupported Python import".into());
        }
        let name = import.name().to_string();
        linker
            .func_new(
                import.module(),
                import.name(),
                ty.clone(),
                move |mut caller, params, results| {
                    let memory = caller
                        .get_export("memory")
                        .and_then(|value| value.into_memory())
                        .ok_or_else(|| wasmi::Error::new("Missing Python memory"))?;
                    let (memory, host) = memory.data_and_store_mut(&mut caller);
                    let result = host.call(&name, params, memory)?;
                    if let Some(output) = results.first_mut() {
                        *output = wasmi::Val::I32(result);
                    }
                    Ok(())
                },
            )
            .map_err(|error| error.to_string())?;
    }
    const FUEL_SLICE: u64 = 100_000;
    store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
    let instance = linker
        .instantiate(&mut store, module)
        .and_then(|instance| instance.start(&mut store))
        .map_err(|error| format!("Python memory or instantiation limit: {error}"))?;
    let start = instance
        .get_typed_func::<(), ()>(&store, "_start")
        .map_err(|e| e.to_string())?;
    let mut call = start.call_resumable(&mut store, ());
    let status = loop {
        budget.check_cancelled()?;
        if started.elapsed() >= Duration::from_secs(30) {
            return Err("Python execution limit exceeded (30 seconds)".into());
        }
        match call {
            Ok(TypedResumableCall::Finished(())) => break 0,
            Ok(TypedResumableCall::OutOfFuel(invocation)) => {
                budget.tick_loop()?;
                store
                    .set_fuel(FUEL_SLICE.max(invocation.required_fuel()))
                    .map_err(|e| e.to_string())?;
                call = invocation.resume(&mut store);
            }
            Ok(TypedResumableCall::HostTrap(trap)) => {
                if let Some(code) = store.data().exit {
                    break code;
                }
                return Err(trap.host_error().to_string());
            }
            Err(error) => {
                if let Some(code) = store.data().exit {
                    break code;
                }
                return Err(format!("Python execution failed: {error}"));
            }
        }
    };
    let host = store.data_mut();
    Ok(BuiltinOutcome {
        stdout: crate::vfs::bytes_to_stream_string(&host.stdout),
        stderr: crate::vfs::bytes_to_stream_string(&host.stderr),
        exit_code: status,
    })
}
