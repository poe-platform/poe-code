#![allow(
    clippy::byte_char_slices,
    clippy::collapsible_if,
    clippy::collapsible_match,
    clippy::double_ended_iterator_last,
    clippy::explicit_counter_loop,
    clippy::field_reassign_with_default,
    clippy::for_kv_map,
    clippy::format_in_format_args,
    clippy::if_same_then_else,
    clippy::implicit_saturating_sub,
    clippy::int_plus_one,
    clippy::manual_checked_ops,
    clippy::manual_div_ceil,
    clippy::manual_ignore_case_cmp,
    clippy::manual_is_multiple_of,
    clippy::manual_pattern_char_comparison,
    clippy::manual_range_contains,
    clippy::manual_strip,
    clippy::map_entry,
    clippy::match_like_matches_macro,
    clippy::missing_safety_doc,
    clippy::needless_borrow,
    clippy::needless_late_init,
    clippy::needless_lifetimes,
    clippy::needless_range_loop,
    clippy::nonminimal_bool,
    clippy::op_ref,
    clippy::ptr_arg,
    clippy::question_mark,
    clippy::redundant_guards,
    clippy::result_unit_err,
    clippy::to_digit_is_some,
    clippy::too_many_arguments,
    clippy::type_complexity,
    clippy::unnecessary_cast,
    clippy::unnecessary_mut_passed,
    clippy::unnecessary_sort_by,
    clippy::useless_conversion,
    clippy::useless_format,
    clippy::useless_vec,
    clippy::vec_init_then_push
)]

pub mod agent;
mod background;
pub mod backend;
pub mod budget;
pub mod commands;
pub use commands::document;
pub mod fs;
mod intl;
pub mod shell;
pub mod vfs;
#[cfg(feature = "shell-wasm")]
pub mod wasm;

pub use agent::{
    AgentRunCommandRequest, BackgroundStatus, PoeAgentShellHost, PoeAgentShellOptions, ShellMode,
};
pub use backend::{
    BackendMode, CommandContext, CommandResult, HybridBackend, InvokeOptions, RustCommand,
};
pub use budget::{AllocationGuard, CancellationToken, ExecutionBudget, ShellLimits};
pub use commands::archive::render_dot_svg;
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
pub use fs::RealFuse;
pub use fs::{
    FileStat, FsError, FsErrorCode, FuseMount, MemoryFuse, MemoryVfs, MemoryVfsLimits, MountFuse, OverlayFuse,
    VfsEntryKind, VfsFileEntry,
};
pub use shell::{ExecOptions, ExecOutput, Shell, ShellOptions};

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use super::*;
    use std::sync::Arc;

    #[test]
    fn unit_crate_root_public_api_shell_and_vfs_smoke() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/workspace").unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                cwd: Some("/workspace".into()),
                ..Default::default()
            },
        );
        let out = shell.exec("printf 'root-api:%s' \"$(pwd)\"").unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(out.stdout, "root-api:/workspace");
    }

    #[test]
    fn unit_crate_root_limits_and_overlay_execution() {
        let base = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_directory(&base, "/work").unwrap();
        seed_file(&base, "/work/a.txt", b"initial\n").unwrap();
        let overlay = Arc::new(crate::vfs::overlay::OverlayFuse::new(Arc::new(base.fuse()), Arc::new(upper.fuse())).unwrap());
        let mut shell = Shell::new(
            overlay.clone(),
            ShellOptions {
                cwd: Some("/work".into()),
                ..Default::default()
            },
        );
        let out = shell
            .exec("echo updated > /work/a.txt && cat /work/a.txt")
            .unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(out.stdout, "updated\n");
        assert_eq!(contents(&base, "/work/a.txt").unwrap(), b"initial\n");
    }
}
