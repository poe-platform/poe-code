use crate::{MemoryFs, cli::CliResult, commands::plumbing::init_with_format, utils::join};

pub(crate) fn run(
    fs: &MemoryFs,
    cwd: &str,
    worktree: Option<&str>,
    gitdir: Option<&str>,
    args: &[&str],
) -> CliResult {
    let mut bare = false;
    let mut object_format = None;
    let mut quiet = false;
    let mut branch = "master";
    let mut directory = None;
    let mut positional = false;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i];
        if !positional && arg == "--" {
            positional = true;
        } else if !positional && matches!(arg, "--bare" | "-q" | "--quiet") {
            if arg == "--bare" {
                bare = true;
            } else {
                quiet = true;
            }
        } else if !positional
            && (matches!(arg, "-b" | "--initial-branch" | "--object-format")
                || arg.starts_with("--initial-branch=")
                || arg.starts_with("--object-format=")
                || arg.starts_with("-b"))
        {
            let (name, value) = if let Some(pair) = arg.split_once('=') {
                pair
            } else if let Some(value) = arg.strip_prefix("-b").filter(|v| !v.is_empty()) {
                ("-b", value)
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return CliResult::err(129, format!("error: {arg} requires a value\n"));
                };
                (arg, *value)
            };
            if name == "--object-format" {
                object_format = Some(match value {
                    "sha1" => crate::ObjectFormat::Sha1,
                    "sha256" => crate::ObjectFormat::Sha256,
                    _ => return CliResult::err(
                        128,
                        format!("fatal: unsupported object format '{value}'; this engine supports SHA-1 and SHA-256\n"),
                    ),
                });
            } else {
                branch = value;
            }
        } else if !positional && arg.starts_with('-') {
            return CliResult::err(129, format!("error: unknown option '{arg}'\n"));
        } else if directory.replace(arg).is_some() {
            return CliResult::err(129, "error: too many arguments to git init\n");
        }
        i += 1;
    }
    if branch.is_empty() || branch.starts_with('-') || !crate::is_valid_ref(branch, true) {
        return CliResult::err(
            128,
            format!("fatal: invalid initial branch name: '{branch}'\n"),
        );
    }
    let target = match directory {
        Some(path) if path.starts_with('/') => path.to_string(),
        Some(path) => join(&[cwd, path]),
        None => worktree.unwrap_or(cwd).to_string(),
    };
    let gdir = gitdir.map(str::to_string).unwrap_or_else(|| {
        if bare {
            target.clone()
        } else {
            join(&[&target, ".git"])
        }
    });
    let reinitialized = fs.exists(&join(&[&gdir, "config"]));
    match init_with_format(fs, Some(&target), gitdir, bare, Some(branch), object_format) {
        Ok(()) => CliResult::ok(if quiet {
            String::new()
        } else {
            let verb = if reinitialized {
                "Reinitialized existing"
            } else {
                "Initialized empty"
            };
            format!("{verb} Git repository in {gdir}/\n")
        }),
        Err(e) => CliResult::err(128, format!("fatal: {}\n", e.message)),
    }
}
