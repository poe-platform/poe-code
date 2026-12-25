use crate::cli::CliResult;

pub(crate) fn run(topic: &str) -> CliResult {
    let text = match topic {
        "git" => {
            "usage: git [<options>] <command> [<args>]\n\nCommon commands:\n  init       Create a repository\n  clone      Copy a repository\n  add        Stage files\n  status     Inspect working tree changes\n  diff       Compare file contents\n  commit     Record staged changes\n  log        Inspect commit history\n  blame      Show the origin of file lines\n  branch     Manage branches\n  checkout   Switch branches or restore files\n  fetch      Download repository history\n  pull       Fetch and integrate history\n  push       Upload repository history\n\nUse git help init or git help blame for supported options.\n"
        }
        "init" => {
            "usage: git init [-q | --quiet] [--bare] \n                [-b <name> | --initial-branch=<name>]\n                [--object-format=<sha1|sha256>] [--] [<directory>]\n\nCreate a repository, or reinitialize an existing repository.\n  -b, --initial-branch <name>  Set the initial branch\n  -q, --quiet                  Suppress the initialization message\n  --bare                       Create without a working tree\n  --object-format=<format>      Use SHA-1 or SHA-256 objects\nUnknown options and unsupported object formats fail before creating files.\n"
        }
        "blame" => {
            "usage: git blame [<options>] [<revision>] [--] <file>\n\nShow the commit and author responsible for each line.\n  -l                           Show full object IDs\n  -L <start>,<end>              Select numeric line ranges\n  -p, --porcelain               Emit machine-readable attribution\n  --line-porcelain              Repeat metadata for every line\n  -w                           Ignore whitespace changes\n  -M[<score>]                  Detect moved blocks within a file (default 20)\n  -C[<score>]                  Detect copied blocks (default 40)\n                               Repeat to search more files\nOther upstream blame options are rejected.\n"
        }
        _ => return CliResult::err(1, format!("error: no built-in help for '{topic}'\n")),
    };
    CliResult::ok(text)
}
