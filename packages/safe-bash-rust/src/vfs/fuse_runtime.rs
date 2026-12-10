//! Path traversal over retained FUSE authority, shared by filesystem consumers.
mod directory;
mod driver;
mod io;
mod mutations;
mod output;
pub use directory::{
    FuseDirectoryStream, FuseReadDirectoryOptions, iterate_fuse_directory, read_fuse_directory,
};
pub use driver::run_fuse_future;
pub(crate) use io::{combine_cleanup, open_resolved, read_resolved_fuse_file_stream};
pub use io::{
    FuseReadOptions, FuseReadStream, OpenedFuseFile, open_fuse_file, read_fuse_file,
    read_fuse_file_stream,
};
pub use mutations::{
    FuseMkdirPathOptions, FuseRemovePathOptions, ResolvedFuseParent, link_fuse_path,
    mkdir_fuse_path, remove_fuse_path, rename_fuse_path, resolve_fuse_parent, rmdir_fuse_path,
    setattr_fuse_path, symlink_fuse_path,
};
pub(crate) use output::FuseOutputStream;
pub use output::{
    open_fuse_output_checked,
    OpenFuseOutputOptions, open_fuse_output, write_fuse_file, write_fuse_file_stream,
};

use super::VfsEntryKind;
use super::fuse::*;
use std::collections::VecDeque;

#[derive(Clone)]
pub struct ResolveFusePathOptions<'a> {
    pub operation: FuseOptions<'a>,
    pub follow_final: bool,
    pub max_symlinks: usize,
    /// Per-execution limits intersect the owning provider's limits. Shell hosts
    /// pass their pathname component budget here, including expanded links.
    pub path_limits: Option<FusePathLimits>,
    /// Borrowed directory authority. Attempts to escape it reject EACCES.
    pub root: Option<FuseInode>,
}

impl Default for ResolveFusePathOptions<'_> {
    fn default() -> Self {
        Self {
            operation: FuseOptions::default(),
            follow_final: true,
            max_symlinks: 40,
            path_limits: None,
            root: None,
        }
    }
}

/// The displayed path can become stale on rename; only the retained inode and
/// bindings grant authority. Explicitly forget to observe cleanup failures.
/// Dropping also releases all acquired references, including on early return.
pub struct ResolvedFusePath<'a> {
    pub entry: FuseEntry,
    pub canonical_path: Vec<u8>,
    pub ancestors: Vec<FuseAncestorBinding>,
    references: LookupReferences<'a>,
}

impl ResolvedFusePath<'_> {
    pub(crate) fn take_lookups(&mut self) -> Vec<FuseInode> {
        std::mem::take(&mut self.references.owned)
    }

    pub fn forget(&mut self) -> Result<(), String> {
        self.references.forget()
    }
}

/// A retained destination and its observed bindings, without creating a file.
/// A missing final lookup is only an observation: the retained parent may have
/// detached concurrently. Publication must validate these ancestor bindings and
/// the live parent atomically with its entry/revision comparison.
pub struct FusePublicationTarget<'a> {
    pub parent: FuseInode,
    pub name: Vec<u8>,
    pub canonical_path: Vec<u8>,
    pub entry: Option<FuseEntry>,
    pub ancestors: Vec<FuseAncestorBinding>,
    references: LookupReferences<'a>,
}

impl FusePublicationTarget<'_> {
    /// Absence and an unversioned existing entry are distinct publication conditions.
    pub fn expected_revision(&self) -> Result<Option<FuseRevision>, String> {
        self.entry.as_ref().map(|entry| {
            entry.stat.revision.clone().ok_or_else(|| "ENOTSUP: existing entry has no revision".to_owned())
        }).transpose()
    }

    /// Retain this target until every dependent operation has settled.
    pub fn entry_binding(&self) -> Result<FuseEntryBinding, String> {
        Ok(FuseEntryBinding {
            parent: self.parent,
            name: self.name.clone(),
            expected: self.expected_revision()?,
        })
    }

    pub fn forget(&mut self) -> Result<(), String> {
        self.references.forget()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WalkMode {
    Path,
    Target,
    OptionalPath,
}

enum Resolution<'a> {
    Missing(String),
    Path(ResolvedFusePath<'a>),
    Target(FusePublicationTarget<'a>),
}

struct LookupReferences<'a> {
    fs: &'a dyn FuseFileSystem,
    owned: Vec<FuseInode>,
    completion: Option<Result<(), String>>,
}

impl LookupReferences<'_> {
    fn forget(&mut self) -> Result<(), String> {
        if let Some(result) = &self.completion {
            return result.clone();
        }
        let mut result = Ok(());
        for ino in self.owned.drain(..).rev() {
            if let Err(error) = self.fs.forget(ino, 1) {
                if result.is_ok() {
                    result = Err(error);
                } else {
                    if let Err(first) = &mut result {
                        first.push_str("; additional lookup cleanup failure: ");
                        first.push_str(&error);
                    }
                }
            }
        }
        self.completion = Some(result.clone());
        result
    }
}

impl Drop for LookupReferences<'_> {
    fn drop(&mut self) {
        // A library must not write host stderr. Call forget explicitly to
        // observe cleanup errors; Drop only guarantees best-effort retirement.
        if self.completion.is_none() {
            let _ = self.forget();
        }
    }
}

fn components(bytes: &[u8]) -> impl Iterator<Item = Vec<u8>> + '_ {
    bytes
        .split(|b| *b == b'/')
        .filter(|s| !s.is_empty())
        .map(<[u8]>::to_vec)
}

fn admit_path(limits: &[Option<FusePathLimits>], bytes: usize, count: usize) -> Result<(), String> {
    if limits
        .iter()
        .flatten()
        .any(|limit| bytes > limit.max_path_bytes || count > limit.max_path_components)
    {
        return Err("ENAMETOOLONG: path expansion exceeds filesystem limits".into());
    }
    Ok(())
}

/// Symlinks expand before dotdot. Absolute links restart at the retained root
/// or the narrower annotated provider boundary. No normalized spelling is used
/// Observe path metadata and retire every lookup before returning to the caller.
pub fn stat_fuse_path(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
) -> Result<FuseStat, String> {
    let ResolvedFusePath { entry, mut references, .. } = resolve_fuse_path(fs, path, options)?;
    io::combine_cleanup(Ok(entry.stat), references.forget())
}

/// to reacquire authority, and all lookups survive until the result is retired.
pub fn resolve_fuse_path<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
) -> Result<ResolvedFusePath<'a>, String> {
    let result = walk_fuse_path(fs, path, options, WalkMode::Path).map_err(|error| {
        // The walk has already preserved cleanup failures for cancellation
        // observed after lookup. Also cover failures during root admission.
        if error.starts_with("ECANCELED:") {
            error
        } else {
            options.operation.check().err().unwrap_or(error)
        }
    })?;
    match result {
        Resolution::Path(path) => Ok(path),
        Resolution::Target(_) | Resolution::Missing(_) => unreachable!(),
    }
}

pub fn resolve_fuse_publication_target<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
) -> Result<FusePublicationTarget<'a>, String> {
    match walk_fuse_path(fs, path, options, WalkMode::Target)? {
        Resolution::Missing(_) => unreachable!(),
        Resolution::Target(target) => Ok(target),
        Resolution::Path(mut path) => match path.forget() {
            Ok(()) => Err("EBUSY: publication target is the root".into()),
            Err(cleanup) => Err(format!(
                "EBUSY: publication target is the root; lookup cleanup also failed: {cleanup}"
            )),
        },
    }
}

fn absolute_components<'a>(names: impl IntoIterator<Item = &'a Vec<u8>>) -> Vec<u8> {
    let mut path = Vec::new();
    for name in names {
        path.push(b'/');
        path.extend_from_slice(name);
    }
    if path.is_empty() { path.push(b'/'); }
    path
}

fn walk_fuse_path<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
    mode: WalkMode,
) -> Result<Resolution<'a>, String> {
    walk_with_prefix(fs, path, options, mode, None)
}

pub(super) fn confirm_owning_layer(
    fs: &dyn FuseFileSystem, proof: &FuseFollowConfirmation, root: FuseInode,
    owner_link: &FuseAncestorBinding, controls: &FuseOptions<'_>,
) -> Result<(), String> {
    let options = ResolveFusePathOptions {
        operation: controls.clone(),
        root: (proof.confined || root != fs.root()).then_some(root),
        follow_final: proof.follow_final,
        ..Default::default()
    };
    let mode = if proof.allow_missing { WalkMode::Target } else { WalkMode::Path };
    let mut result = walk_with_prefix(fs, &proof.operand, &options, mode, proof.absolute_prefix.as_deref())
        .map_err(|error| {
            if error.starts_with("ENOENT:") {
                let diagnostic = format!("ENOENT: no such file or directory, realpath '{}'", String::from_utf8_lossy(&proof.operand));
                match error.split_once("; lookup cleanup also failed: ") {
                    Some((_, cleanup)) => format!("{diagnostic}; lookup cleanup also failed: {cleanup}"),
                    None => diagnostic,
                }
            } else { error }
        })?;
    let (path, ancestors, references) = match &mut result {
        Resolution::Path(path) => (&path.canonical_path, &path.ancestors, &mut path.references),
        Resolution::Target(target) => (&target.canonical_path, &target.ancestors, &mut target.references),
        Resolution::Missing(_) => unreachable!(),
    };
    let status = controls.check().and_then(|()| {
        if !ancestors.contains(owner_link) { return Err("EAGAIN: backing symlink changed binding".into()); }
        if *path != proof.canonical { return Err("ENOTSUP: backing filesystem cannot confirm the overlay symlink namespace".into()); }
        Ok(())
    });
    io::combine_cleanup(status, references.forget())
}

fn walk_with_prefix<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
    mode: WalkMode,
    absolute_prefix: Option<&[u8]>,
) -> Result<Resolution<'a>, String> {
    let target = mode == WalkMode::Target;
    let controls = &options.operation;
    controls.check()?;
    if path.is_empty() {
        return Err("ENOENT: empty path".into());
    }
    if path.contains(&0) {
        return Err("EINVAL: NUL in path".into());
    }
    let mut pending: VecDeque<_> = components(path).collect();
    let mut path_bytes = path.len();
    let mut path_components = pending.len();
    let limits = [fs.path_limits(), options.path_limits];
    admit_path(&limits, path_bytes, path_components)?;
    let max_symlinks = limits
        .iter()
        .flatten()
        .fold(options.max_symlinks, |maximum, limit| {
            maximum.min(limit.max_symlinks)
        });
    let root = options.root.unwrap_or_else(|| fs.root());
    let root_entry = FuseEntry {
        ino: root,
        stat: match fs.getattr(root, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None }) {
            Ok(stat) => stat,
            Err(error) if mode == WalkMode::OptionalPath && error.starts_with("ENOENT:") => {
                controls.check()?;
                return Ok(Resolution::Missing(error));
            }
            Err(error) => {
                return Err(if target {
                    error
                } else {
                    controls.check().err().unwrap_or(error)
                });
            }
        },
        boundary: None,
    };
    controls.check()?;
    let mut chain = vec![root_entry];
    let mut names: Vec<Vec<u8>> = Vec::new();
    let mut references = LookupReferences {
        fs,
        owned: Vec::new(),
        completion: None,
    };
    let mut ancestors = Vec::new();
    let mut boundary = None;
    let mut boundary_index = None;
    let mut require_directory = path.last() == Some(&b'/');
    let mut absent = None;
    let mut follows = Vec::new();
    let mut followed = 0;
    let mut expansions: Vec<(FuseInode, FuseInode, usize)> = Vec::new();
    let result = (|| -> Result<(), String> {
        let access_error = |error: String, operation: &str| {
            if matches!(error.as_str(), "EACCES: access denied" | "EACCES: permission denied" | "EACCES: directory search denied") {
                format!("EACCES: permission denied, {operation} '{}'", super::bytes_to_stream_string(path))
            } else {
                error
            }
        };
        while !pending.is_empty() {
            while expansions
                .last()
                .is_some_and(|(_, _, remaining)| pending.len() <= *remaining)
            {
                expansions.pop();
            }
            controls.check()?;
            let parent = chain.last().unwrap();
            if parent.stat.metadata.kind != VfsEntryKind::Directory {
                return Err("ENOTDIR: path parent is not a directory".into());
            }
            let name = pending.pop_front().unwrap();
            if name == b"." || name == b".." {
                fs.access(parent.ino, 1, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })
                    .map_err(|error| access_error(error, "stat"))?;
                controls.check()?;
                if name == b".." {
                    if options.root.is_some() && chain.len() == 1
                        || boundary_index == Some(chain.len() - 1)
                    {
                        return Err("EACCES: path escapes retained root".into());
                    }
                    if chain.len() > 1 {
                        chain.pop();
                        names.pop();
                    }
                }
                continue;
            }
            let entry = match fs.lookup(parent.ino, &name, controls) {
                Ok(entry) => entry,
                Err(error)
                    if target
                        && pending.is_empty()
                        && !require_directory
                        && error.starts_with("ENOENT:") =>
                {
                    absent = Some((parent.ino, name));
                    break;
                }
                Err(error) => return Err(access_error(error, "lstat")),
            };
            references.owned.push(entry.ino);
            ancestors.push(FuseAncestorBinding {
                parent: parent.ino,
                name: name.clone(),
                ino: entry.ino,
            });
            controls.check()?;
            if boundary.is_some() && entry.boundary != boundary {
                return Err("EACCES: path escapes symlink domain".into());
            }
            if entry.stat.metadata.kind == VfsEntryKind::Symlink
                && (!pending.is_empty() || require_directory || options.follow_final)
            {
                followed += 1;
                if followed > max_symlinks
                    || expansions
                        .iter()
                        .any(|(ino, from, _)| *ino == entry.ino && *from == parent.ino)
                {
                    return Err("ELOOP: too many symbolic links".into());
                }
                expansions.push((entry.ino, parent.ino, pending.len()));
                if boundary.is_none() && entry.boundary.is_some() {
                    boundary = entry.boundary;
                    boundary_index = chain
                        .iter()
                        .position(|ancestor| Some(ancestor.ino) == boundary);
                }
                let start = boundary_index.unwrap_or(0);
                let mut operand = absolute_components(names[start..].iter().chain([&name]).chain(pending.iter()));
                if require_directory { operand.push(b'/'); }
                let allow_missing = !options.follow_final && !require_directory
                    && pending.back().is_some_and(|last| last != b"." && last != b"..");
                follows.push((start, FuseFollowConfirmation {
                    root: chain[start].ino,
                    link: ancestors.last().unwrap().clone(),
                    operand,
                    canonical: Vec::new(),
                    confined: options.root.is_some() || boundary.is_some(),
                    follow_final: options.follow_final || require_directory || pending.is_empty(),
                    allow_missing,
                    absolute_prefix: absolute_prefix.map(<[u8]>::to_vec),
                }));
                let target = fs.readlink(entry.ino, controls)?;
                controls.check()?;
                if target.contains(&0) {
                    return Err("EIO: invalid symlink target".into());
                }
                let target = match absolute_prefix {
                    Some(prefix) if target.first() == Some(&b'/') && !prefix.is_empty() => {
                        let relative = target.strip_prefix(prefix).ok_or("EACCES: symlink leaves rooted view")?;
                        if relative.is_empty() { b"/".as_slice() }
                        else if relative[0] == b'/' { relative }
                        else { return Err("EACCES: symlink leaves rooted view".into()); }
                    }
                    _ => target.as_slice(),
                };
                if target.is_empty() {
                    return Err("ENOENT: empty symlink target".into());
                }
                if pending.is_empty() && target.last() == Some(&b'/') {
                    require_directory = true;
                }
                if target[0] == b'/' {
                    chain.truncate(boundary_index.unwrap_or(0) + 1);
                    names.truncate(chain.len() - 1);
                }
                let next: Vec<_> = components(target).collect();
                path_bytes = path_bytes
                    .checked_add(target.len())
                    .ok_or("ENAMETOOLONG: expanded path overflow")?;
                path_components = path_components
                    .checked_add(next.len())
                    .ok_or("ENAMETOOLONG: expanded path overflow")?;
                admit_path(&limits, path_bytes, path_components)?;
                for name in next.into_iter().rev() {
                    pending.push_front(name);
                }
            } else {
                chain.push(entry);
                names.push(name);
            }
        }
        if require_directory {
            let entry = chain.last().unwrap();
            if entry.stat.metadata.kind != VfsEntryKind::Directory {
                return Err("ENOTDIR: trailing slash requires a directory".into());
            }
            fs.access(entry.ino, 1, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
        }
        for (start, mut proof) in follows {
            controls.check()?;
            proof.canonical = absolute_components(names[start..].iter().chain(absent.iter().map(|(_, name)| name)));
            proof.allow_missing &= absent.is_some();
            fs.confirm_follow(&proof, controls)?;
        }
        controls.check()?;
        Ok(())
    })();
    if let Err(error) = result {
        let primary = if target {
            error
        } else {
            controls.check().err().unwrap_or(error)
        };
        if mode == WalkMode::OptionalPath && primary.starts_with("ENOENT:") {
            // Expected absence is settled before cleanup. A cleanup ENOENT is
            // still a failure, distinguishable from a missing pathname.
            references.forget()?;
            return Ok(Resolution::Missing(primary));
        }
        return match references.forget() {
            Ok(()) => Err(primary),
            Err(cleanup) => Err(format!("{primary}; lookup cleanup also failed: {cleanup}")),
        };
    }
    let canonical_path = absolute_components(names.iter().chain(absent.iter().map(|(_, name)| name)));
    if target && (absent.is_some() || chain.len() > 1) {
        let (parent, name, entry) = if let Some((parent, name)) = absent {
            (parent, name, None)
        } else {
            let entry = chain.pop().unwrap();
            (chain.last().unwrap().ino, names.pop().unwrap(), Some(entry))
        };
        return Ok(Resolution::Target(FusePublicationTarget {
            parent,
            name,
            canonical_path,
            entry,
            ancestors,
            references,
        }));
    }
    Ok(Resolution::Path(ResolvedFusePath {
        entry: chain.pop().unwrap(),
        canonical_path,
        ancestors,
        references,
    }))
}
