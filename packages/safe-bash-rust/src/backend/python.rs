//! Native host for the same CPython/WASI binary as the Python command package.
//! All guest paths resolve through Fuse. No host filesystem or process is exposed.
use super::wasi;

use crate::budget::ExecutionBudget;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use wasmi::{Config, Engine, ExternType, Linker, Module, Store, TypedResumableCall};

fn interpreter() -> Result<&'static Module, String> {
    static MODULE: OnceLock<Result<Module, String>> = OnceLock::new();
    MODULE
        .get_or_init(|| {
            let mut config = Config::default();
            config.consume_fuel(true);
            Module::new(
                &Engine::new(&config),
                include_bytes!("../../../safe-bash-command-python/src/vendor/python.wasm")
                    .as_slice(),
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
    // Startup options must reach CPython before it imports site. Keep the
    // original arguments after the launcher for sys.orig_argv.
    let argv = std::iter::once(command)
        .chain(
            args.iter()
                .map(String::as_str)
                .take_while(|arg| *arg == "-s"),
        )
        .chain(["-c", include_str!("python/launch.py"), cwd, command])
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
    const FUEL_SLICE: u64 = 100_000;
    linker
        .func_wrap(
            "python_threads",
            "yield",
            |mut caller: wasmi::Caller<'_, wasi::Host<'_>>| -> Result<(), wasmi::Error> {
                // A yield unwinds to the scheduler; reserve fuel for Asyncify's
                // bookkeeping even when the guest reached the end of its slice.
                caller.set_fuel(FUEL_SLICE)?;
                let state = caller
                    .get_export("asyncify_get_state")
                    .unwrap()
                    .into_func()
                    .unwrap()
                    .typed::<(), i32>(&caller)?
                    .call(&mut caller, ())?;
                if state == 2 {
                    caller
                        .get_export("asyncify_stop_rewind")
                        .unwrap()
                        .into_func()
                        .unwrap()
                        .typed::<(), ()>(&caller)?
                        .call(&mut caller, ())?;
                } else {
                    let data = caller
                        .get_export("fiber_data")
                        .unwrap()
                        .into_func()
                        .unwrap()
                        .typed::<(), i32>(&caller)?
                        .call(&mut caller, ())?;
                    caller
                        .get_export("asyncify_start_unwind")
                        .unwrap()
                        .into_func()
                        .unwrap()
                        .typed::<i32, ()>(&caller)?
                        .call(&mut caller, data)?;
                }
                Ok(())
            },
        )
        .map_err(|error| error.to_string())?;
    for import in module.imports() {
        if import.module() == "python_threads" && import.name() == "yield" {
            continue;
        }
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
    store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
    let instance = linker
        .instantiate(&mut store, module)
        .and_then(|instance| instance.start(&mut store))
        .map_err(|error| format!("Python memory or instantiation limit: {error}"))?;
    let start = instance
        .get_typed_func::<(), ()>(&store, "_start")
        .map_err(|e| e.to_string())?;
    let run = instance
        .get_typed_func::<(), ()>(&store, "fiber_run")
        .map_err(|e| e.to_string())?;
    let next = instance
        .get_typed_func::<(), i32>(&store, "fiber_next")
        .map_err(|e| e.to_string())?;
    let select = instance
        .get_typed_func::<i32, i32>(&store, "fiber_select")
        .map_err(|e| e.to_string())?;
    let stack = instance
        .get_typed_func::<(), i32>(&store, "fiber_stack")
        .map_err(|e| e.to_string())?;
    let data = instance
        .get_typed_func::<(), i32>(&store, "fiber_data")
        .map_err(|e| e.to_string())?;
    let state = instance
        .get_typed_func::<(), i32>(&store, "asyncify_get_state")
        .map_err(|e| e.to_string())?;
    let stop = instance
        .get_typed_func::<(), ()>(&store, "asyncify_stop_unwind")
        .map_err(|e| e.to_string())?;
    let rewind = instance
        .get_typed_func::<i32, ()>(&store, "asyncify_start_rewind")
        .map_err(|e| e.to_string())?;
    let tick = instance
        .get_typed_func::<i64, ()>(&store, "fiber_tick")
        .map_err(|e| e.to_string())?;
    let pointer = instance
        .get_global(&store, "__stack_pointer")
        .ok_or("Missing Python stack pointer")?;
    let main_stack = pointer.get(&store);
    let stack_limits = instance
        .get_typed_func::<(i32, i32), ()>(&store, "__set_stack_limits")
        .map_err(|e| e.to_string())?;
    stack_limits
        .call(&mut store, (main_stack.i32().unwrap(), 128))
        .map_err(|e| e.to_string())?;
    let mut current = 0;
    let mut last_tick = Instant::now();
    let mut call = start.call_resumable(&mut store, ());
    let status = loop {
        budget.check_cancelled()?;
        if started.elapsed() >= Duration::from_secs(30) {
            return Err("Python execution limit exceeded (30 seconds)".into());
        }
        match call {
            Ok(TypedResumableCall::Finished(())) => {
                budget.tick_loop()?;
                store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
                if state.call(&mut store, ()).map_err(|e| e.to_string())? == 1 {
                    stop.call(&mut store, ()).map_err(|e| e.to_string())?;
                } else if current == 0 {
                    break 0;
                }
                current = loop {
                    budget.check_cancelled()?;
                    if started.elapsed() >= Duration::from_secs(30) {
                        return Err("Python execution limit exceeded (30 seconds)".into());
                    }
                    store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
                    let ready = next.call(&mut store, ()).map_err(|e| e.to_string())?;
                    if ready >= 0 {
                        break ready;
                    }
                    std::thread::sleep(Duration::from_millis(1));
                };
                let resume = select
                    .call(&mut store, current)
                    .map_err(|e| e.to_string())?;
                let top = if current == 0 {
                    main_stack.clone()
                } else {
                    wasmi::Val::I32(stack.call(&mut store, ()).map_err(|e| e.to_string())?)
                };
                let base = top.i32().unwrap();
                stack_limits
                    .call(
                        &mut store,
                        (
                            base,
                            if current == 0 {
                                128
                            } else {
                                base - 512 * 1024 + 128
                            },
                        ),
                    )
                    .map_err(|e| e.to_string())?;
                pointer.set(&mut store, top).map_err(|e| e.to_string())?;
                if resume != 0 {
                    let saved = data.call(&mut store, ()).map_err(|e| e.to_string())?;
                    rewind.call(&mut store, saved).map_err(|e| e.to_string())?;
                }
                call = if current == 0 { start } else { run }.call_resumable(&mut store, ());
            }
            Ok(TypedResumableCall::OutOfFuel(invocation)) => {
                budget.tick_loop()?;
                store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
                if last_tick.elapsed() >= Duration::from_millis(5)
                    && state.call(&mut store, ()).map_err(|e| e.to_string())? == 0
                {
                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_nanos() as i64;
                    tick.call(&mut store, now).map_err(|e| e.to_string())?;
                    last_tick = Instant::now();
                }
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
