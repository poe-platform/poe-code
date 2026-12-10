use super::*;
use crate::vfs::fuse::{FuseAncestorBinding, FuseEntry, FuseInode};
use crate::vfs::fuse_runtime::{FuseRemovePathOptions, remove_fuse_path};

pub(super) fn cmd_rm(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut force = false;
    let mut interactive = "never";
    let mut recursive = false;
    let mut dir_mode = false;
    let mut verbose = false;
    let mut targets = Vec::new();
    let mut opts_done = false;
    for a in args {
        if !opts_done && a == "--" {
            opts_done = true;
            continue;
        }
        if !opts_done && a.starts_with('-') && a.len() > 1 {
            if a == "--force" {
                force = true;
                interactive = "never";
            } else if a == "--interactive" || a.starts_with("--interactive=") {
                let policy = if a == "--interactive" {
                    "always"
                } else {
                    &a["--interactive=".len()..]
                };
                let policies = [
                    ("never", "never"),
                    ("no", "never"),
                    ("none", "never"),
                    ("once", "once"),
                    ("always", "always"),
                    ("yes", "always"),
                ];
                let mut modes = std::collections::BTreeSet::new();
                if !policy.is_empty() {
                    for (name, mode) in policies {
                        if name.starts_with(policy) {
                            modes.insert(mode);
                        }
                    }
                }
                if modes.len() != 1 {
                    return err_out(
                        &format!("rm: invalid argument '{policy}' for '--interactive'\n"),
                        2,
                    );
                }
                interactive = modes.into_iter().next().unwrap();
                if interactive == "always" {
                    force = false;
                }
            } else if a == "--recursive" {
                recursive = true;
            } else if a == "--dir" {
                dir_mode = true;
            } else if a == "--verbose" {
                verbose = true;
            } else if !a.starts_with("--") {
                for ch in a[1..].chars() {
                    match ch {
                        'f' => {
                            force = true;
                            interactive = "never";
                        }
                        'i' => {
                            interactive = "always";
                            force = false;
                        }
                        'I' => {
                            interactive = "once";
                        }
                        'r' | 'R' => recursive = true,
                        'd' => dir_mode = true,
                        'v' => verbose = true,
                        _ => return err_out(&format!("rm: invalid option -- '{ch}'\n"), 2),
                    }
                }
            } else {
                return err_out(&format!("rm: unrecognized option '{a}'\n"), 2);
            }
        } else {
            targets.push(a.clone());
        }
    }
    if targets.is_empty() {
        if force {
            return ok_out("");
        }
        return err_out("rm: missing operand\n", 2);
    }
    let stdout = String::new();
    let mut stderr = String::new();
    let mut answers = PromptAnswers::new(stdin);
    if interactive == "once" && (recursive || targets.len() > 3) {
        stderr.push_str(&format!(
            "rm: remove {} argument{}{}?",
            targets.len(),
            if targets.len() == 1 { "" } else { "s" },
            if recursive { " recursively" } else { "" }
        ));
        stderr.push(' ');
        let accepted = match answers.yes(true) {
            Ok(v) => v,
            Err(e) => {
                stderr.push_str(&format!("rm: {e}\n"));
                return BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: 1,
                };
            }
        };
        if !accepted {
            return BuiltinOutcome {
                stdout,
                stderr,
                exit_code: 0,
            };
        }
    }

    let mut rm = Remove {
        fs,
        budget,
        force,
        recursive,
        dir_mode,
        verbose,
        prompt: interactive == "always",
        answers,
        stdout,
        stderr,
    };
    let mut code = 0;
    {
        for operand in &targets {
            let Ok(path) = command_operand(cwd, operand) else {
                continue;
            };
            if let Err(e) = rm.preflight(&path)
                && (e.starts_with("ENOTSUP:")
                    || e.starts_with("EROFS:")
                    || e.starts_with("ENOTEMPTY:")
                    || e.contains("Execution aborted:"))
            {
                rm.stderr.push_str(&format!("rm: {e}\n"));
                return BuiltinOutcome {
                    stdout: rm.stdout,
                    stderr: rm.stderr,
                    exit_code: 1,
                };
            }
        }
    }
    for operand in targets {
        let path = match command_operand(cwd, &operand) {
            Ok(p) => p,
            Err(e) => {
                rm.stderr.push_str(&format!("rm: {e}\n"));
                code = 1;
                continue;
            }
        };
        let result = if path == "/"
            || matches!(
                operand.trim_end_matches('/').rsplit('/').next(),
                Some("." | "..")
            ) {
            Err(format!(
                "EBUSY: refusing to remove root, '.' or '..' '{path}'"
            ))
        } else {
            rm.remove(&operand, &path)
        };
        if let Err(e) = result {
            rm.stderr.push_str(&format!("rm: {e}\n"));
            code = 1;
            if e.contains("Execution aborted:") {
                break;
            }
        }
    }
    BuiltinOutcome {
        stdout: rm.stdout,
        stderr: rm.stderr,
        exit_code: code,
    }
}

struct Remove<'a, 'b> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    force: bool,
    recursive: bool,
    dir_mode: bool,
    verbose: bool,
    prompt: bool,
    answers: PromptAnswers<'b>,
    stdout: String,
    stderr: String,
}

impl Remove<'_, '_> {
    fn preflight(&self, path: &str) -> Result<(), String> {
        if self.recursive && !self.prompt || !self.dir_mode && !self.prompt {
            return Ok(());
        }
        let options = self.budget.fuse_path_options(path)?;
        let mut parent = resolve_fuse_parent(self.fs, &stream_string_to_bytes(path), &options)?;
        let result = (|| {
            if !parent.path.entry.stat.snapshot_rmdir {
                return Ok(());
            }
            let entry = self
                .fs
                .lookup(parent.path.entry.ino, &parent.name, &options.operation)?;
            let result = if entry.stat.metadata.kind == VfsEntryKind::Directory {
                Err(format!("ENOTSUP: operation not supported, rmdir '{path}'"))
            } else {
                Ok(())
            };
            combine_cleanup(result, self.fs.forget(entry.ino, 1))
        })();
        combine_cleanup(result, parent.path.forget())
    }

    fn removed(&mut self, operand: &str) {
        if self.verbose {
            self.stdout
                .push_str(&format!("removed {}\n", display_operand(operand)));
        }
    }

    fn remove(&mut self, operand: &str, path: &str) -> Result<bool, String> {
        let options = self.budget.fuse_path_options(path)?;
        if !self.prompt && !self.dir_mode {
            let result = run_fuse_future(remove_fuse_path(
                self.fs,
                &stream_string_to_bytes(path),
                &FuseRemovePathOptions {
                    resolution: options,
                    force: self.force,
                    recursive: self.recursive,
                    expected: None,
                },
            ));
            result.map_err(|error| copy_error(&error, "rm", path))?;
            self.removed(operand);
            return Ok(true);
        }
        let fs = self.fs;
        let mut parent = match resolve_fuse_parent(fs, &stream_string_to_bytes(path), &options) {
            Err(error) if self.force && error.starts_with("ENOENT:") => return Ok(true),
            other => other?,
        };
        let result = self.visit(
            parent.path.entry.ino,
            &parent.name,
            &parent.path.ancestors,
            operand,
            path,
            parent.trailing_slash,
        );
        combine_cleanup(result, parent.path.forget())
    }

    fn visit(
        &mut self,
        parent: FuseInode,
        name: &[u8],
        ancestors: &[FuseAncestorBinding],
        operand: &str,
        path: &str,
        trailing_slash: bool,
    ) -> Result<bool, String> {
        let fs = self.fs;
        let options = self.budget.fuse_path_options(path)?;
        let entry = match fs.lookup(parent, name, &options.operation) {
            Err(error) if self.force && error.starts_with("ENOENT:") => return Ok(true),
            other => other?,
        };
        let result = if trailing_slash && entry.stat.metadata.kind != VfsEntryKind::Directory {
            Err(format!("ENOTDIR: not a directory, rm '{path}'"))
        } else {
            self.visit_entry(parent, name, ancestors, &entry, operand, path)
        };
        combine_cleanup(result, fs.forget(entry.ino, 1))
    }

    fn visit_entry(
        &mut self,
        parent: FuseInode,
        name: &[u8],
        ancestors: &[FuseAncestorBinding],
        entry: &FuseEntry,
        operand: &str,
        path: &str,
    ) -> Result<bool, String> {
        let fs = self.fs;
        let options = self.budget.fuse_path_options(path)?;
        let directory = entry.stat.metadata.kind == VfsEntryKind::Directory;
        if directory && !self.dir_mode && !self.recursive {
            return Err(format!("EISDIR: illegal operation on a directory '{path}'"));
        }
        let owner = fs.getattr(parent, None, &options.operation)?;
        if directory && owner.snapshot_rmdir {
            return Err(format!("ENOTSUP: operation not supported, rmdir '{path}'"));
        }
        if self.prompt && (!owner.conditional_removal || entry.stat.revision.is_none()) {
            return Err(format!(
                "ENOTSUP: conditional removal unavailable, rm '{path}'"
            ));
        }
        let mut removed_children = false;
        if self.recursive && directory {
            let mut listing = options.clone();
            listing.root = Some(entry.ino);
            let children = read_fuse_directory(
                fs,
                b".",
                &FuseReadDirectoryOptions {
                    resolution: listing,
                    max_entries: Some(
                        self.budget.limits.max_memory_bytes
                            / std::mem::size_of::<FuseDirectoryEntry>(),
                    ),
                    max_bytes: Some(self.budget.limits.max_memory_bytes),
                },
            )?;
            if !children.is_empty() {
                if self.prompt {
                    self.stderr.push_str(&format!(
                        "rm: descend into directory {}? ",
                        display_operand(operand)
                    ));
                    if !self.answers.yes(true)? {
                        return Ok(false);
                    }
                }
                let mut bindings = ancestors.to_vec();
                bindings.push(FuseAncestorBinding {
                    parent,
                    name: name.to_vec(),
                    ino: entry.ino,
                });
                let mut all = true;
                for child in children {
                    let display_name = bytes_to_stream_string(&child.name);
                    let display = child_disp_path(operand.trim_end_matches('/'), &display_name);
                    let child_path = child_disp_path(path.trim_end_matches('/'), &display_name);
                    all &= self.visit(
                        entry.ino,
                        &child.name,
                        &bindings,
                        &display,
                        &child_path,
                        false,
                    )?;
                }
                if !all {
                    return Ok(false);
                }
                removed_children = true;
            }
        }
        if self.prompt {
            let kind = match entry.stat.metadata.kind {
                VfsEntryKind::Directory => "directory",
                VfsEntryKind::Symlink => "symbolic link",
                _ if entry.stat.metadata.size == 0 => "regular empty file",
                _ => "regular file",
            };
            self.stderr
                .push_str(&format!("rm: remove {kind} {}? ", display_operand(operand)));
            if !self.answers.yes(true)? {
                return Ok(false);
            }
        }
        let expected = if removed_children && owner.conditional_removal {
            fs.getattr(entry.ino, None, &options.operation)?.revision
        } else {
            entry.stat.revision.clone()
        };
        let remove = FuseRemoveOptions {
            mutation: FuseMutationOptions {
                operation: options.operation,
                ancestors: if self.prompt { ancestors } else { &[] },
                ..Default::default()
            },
            expected: if owner.conditional_removal {
                expected
            } else {
                None
            },
            ..Default::default()
        };
        let result = if directory {
            fs.rmdir(parent, name, &remove)
        } else {
            fs.unlink(parent, name, &remove)
        };
        run_fuse_future(result)
            .map_err(|error| copy_error(&error, if directory { "rmdir" } else { "rm" }, path))?;
        self.removed(operand);
        Ok(true)
    }
}
