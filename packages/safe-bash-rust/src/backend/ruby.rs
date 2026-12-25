//! Bundled Ruby/WASI with read-only libraries and caller-owned Fuse files.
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
                include_bytes!("../../vendor/ruby/ruby.wasm").as_slice(),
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
    fs: std::sync::Arc<dyn FuseFileSystem>,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
    budget.check_cancelled()?;
    let started = Instant::now();
    let module = interpreter()?;
    budget.check_cancelled()?;
    let libraries = libraries()?;
    let mounted = crate::vfs::mount::MountFuse::new(vec![
        crate::vfs::mount::FuseMount {
            path: "/".into(),
            core: fs,
            read_only: false,
        },
        crate::vfs::mount::FuseMount {
            path: "/usr/local/lib".into(),
            core: std::sync::Arc::new(libraries.fuse()),
            read_only: true,
        },
    ])?;
    let argv = [command, "-C", cwd, "-r/usr/local/lib/safe_bash_startup.rb"]
        .into_iter()
        .chain(args.iter().map(String::as_str))
        .map(str::to_owned)
        .collect();
    let mut host = super::wasi::Host::new(&mounted, budget, stdin, argv)?;
    host.env = env
        .iter()
        .filter(|(key, _)| crate::shell::is_exported_scalar(env, key))
        .map(|(key, value)| format!("{key}={value}").into_bytes())
        .collect();
    host.allocations
        .reserve(host.env.iter().map(Vec::len).sum())?;
    let mut store = Store::new(module.engine(), host);
    store.limiter(|host| host);
    let mut linker = Linker::<super::wasi::Host<'_>>::new(module.engine());
    for import in module.imports() {
        let ExternType::Func(ty) = import.ty() else {
            return Err("Unsupported Ruby import".into());
        };
        if import.module() != "wasi_snapshot_preview1" {
            return Err("Unsupported Ruby import".into());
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
                        .ok_or_else(|| wasmi::Error::new("Missing Ruby memory"))?;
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
        .map_err(|error| format!("Ruby memory or instantiation limit: {error}"))?;
    let start = instance
        .get_typed_func::<(), ()>(&store, "_start")
        .map_err(|e| e.to_string())?;
    let mut call = start.call_resumable(&mut store, ());
    let status = loop {
        budget.check_cancelled()?;
        if started.elapsed() >= Duration::from_secs(30) {
            return Err("Ruby execution limit exceeded (30 seconds)".into());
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
                return Err(format!("Ruby execution failed: {error}"));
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

fn libraries() -> Result<&'static crate::MemoryVfs, String> {
    use crate::vfs::fuse_runtime::*;
    static LIBRARIES: OnceLock<Result<crate::MemoryVfs, String>> = OnceLock::new();
    LIBRARIES
        .get_or_init(|| {
            let memory = crate::MemoryVfs::new();
            let fs = memory.fuse();
            for entry in crate::commands::codecs::parse_zip_archive(include_bytes!(
                "../../vendor/ruby/libraries.zip"
            ))? {
                let path = format!("/{}", entry.name);
                let (parent, _) = path.rsplit_once('/').ok_or("Invalid Ruby library path")?;
                if !parent.is_empty() {
                    run_fuse_future(mkdir_fuse_path(
                        &fs,
                        parent.as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    ))?;
                }
                run_fuse_future(write_fuse_file(
                    &fs,
                    path.as_bytes(),
                    &entry.content,
                    &Default::default(),
                ))?;
            }
            run_fuse_future(write_fuse_file(
                &fs,
                b"/safe_bash_threads.rb",
                include_bytes!("../../../safe-bash-command-ruby/src/threads.rb"),
                &Default::default(),
            ))?;
            run_fuse_future(write_fuse_file(
                &fs,
                b"/safe_bash_startup.rb",
                include_bytes!("ruby/startup.rb"),
                &Default::default(),
            ))?;
            Ok(memory)
        })
        .as_ref()
        .map_err(Clone::clone)
}
