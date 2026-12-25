use super::*;
use crate::vfs::fuse::{
    FuseAccess, FuseByteSource, FuseEntry, FuseFileHandle, FuseFuture, FuseInode, FuseOpenOptions,
    FuseOptions, FuseRevision, FuseGetattrOptions,
};
use std::task::{Context, Poll, ready};

pub(super) fn open_copy_source<'a>(
    fs: &'a dyn FuseFileSystem,
    entry: &FuseEntry,
    budget: &'a ExecutionBudget,
) -> Result<Box<dyn FuseByteSource + 'a>, String> {
    let size = entry.stat.metadata.size;
    let revision = entry
        .stat
        .revision
        .clone()
        .ok_or("ENOTSUP: copy requires a versioned source")?;
    let ino = entry.ino;
    let expected = revision.clone();
    let opening = Box::pin(async move {
        budget.tick_fs_op()?;
        let mutation = FuseMutationOptions {
            operation: FuseOptions {
                cancel: Some(&budget.cancel_token),
                ..Default::default()
            },
            ..Default::default()
        };
        fs.getattr(ino, None, &FuseGetattrOptions {
            operation: mutation.operation.clone(), expected: Some(expected),
        })?;
        fs.open(
            ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &mutation,
        )
        .await
    });
    Ok(Box::new(CopySource {
        fs,
        budget,
        ino,
        revision,
        size,
        offset: 0,
        opening: Some(opening),
        handle: None,
    }))
}

struct CopySource<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    ino: FuseInode,
    revision: FuseRevision,
    size: u64,
    offset: u64,
    opening: Option<FuseFuture<'a, FuseFileHandle>>,
    handle: Option<FuseFileHandle>,
}

impl CopySource<'_> {
    fn close(&mut self) -> Result<(), String> {
        self.opening = None;
        self.handle.take().map_or(Ok(()), |fh| {
            self.fs.release(self.ino, fh, &Default::default())
        })
    }
}

impl Drop for CopySource<'_> {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

impl FuseByteSource for CopySource<'_> {
    fn poll_next(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        let controls = FuseOptions {
            cancel: Some(&self.budget.cancel_token),
            ..Default::default()
        };
        if let Some(opening) = self.opening.as_mut() {
            let opened = ready!(opening.as_mut().poll(cx));
            self.opening = None;
            let fh = match opened {
                Ok(fh) => fh,
                Err(error) => return Poll::Ready(Some(Err(error))),
            };
            self.handle = Some(fh);
            let observed = (|| {
                let stat = self.fs.getattr(self.ino, Some(fh), &FuseGetattrOptions {
                    operation: controls.clone(), expected: None,
                })?;
                if stat.metadata.size > self.budget.limits.max_input_bytes as u64 {
                    return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes", self.budget.limits.max_input_bytes,
                    )));
                }
                let revision = stat.revision.ok_or("ENOTSUP: copy handle revision unavailable")?;
                self.fs.getattr(self.ino, None, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(self.revision.clone()),
                })?;
                Ok((revision, stat.metadata.size))
            })();
            match observed {
                Ok((revision, size)) => { self.revision = revision; self.size = size; }
                Err(error) => return Poll::Ready(Some(combine_cleanup(Err(error), self.close()))),
            }
        }
        let Some(fh) = self.handle else {
            return Poll::Ready(None);
        };
        let read = (|| -> Result<Option<Vec<u8>>, String> {
            self.budget.tick_fs_op()?;
            let remaining = self.size - self.offset;
            let maximum = remaining.saturating_add(1).min(65_536) as usize;
            let bytes = self
                .fs
                .read(self.ino, fh, self.offset, maximum, &controls)?;
            if bytes.len() > maximum {
                return Err("EIO: oversized retained copy read".into());
            }
            if bytes.len() as u64 > remaining {
                return Err("EAGAIN: copy source grew".into());
            }
            if !bytes.is_empty() {
                self.offset += bytes.len() as u64;
                return Ok(Some(bytes));
            }
            self.fs.getattr(self.ino, Some(fh), &FuseGetattrOptions {
                operation: controls.clone(), expected: Some(self.revision.clone()),
            })?;
            if self.offset != self.size {
                return Err("EAGAIN: copy source changed during reading".into());
            }
            Ok(None)
        })();
        match read {
            Ok(Some(bytes)) => Poll::Ready(Some(Ok(bytes))),
            result => Poll::Ready(combine_cleanup(result, self.close()).transpose()),
        }
    }

    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(self.close())
    }
}

use crate::vfs::fuse::{
    FuseAncestorBinding, FuseEntryBinding, FuseExpected, FuseLinkOptions, FuseMkdirOptions,
    FusePublicationBackup, FusePublicationOptions,
};
use crate::vfs::fuse_runtime::{FusePublicationTarget, resolve_fuse_publication_target};
use std::rc::Rc;

fn observed<'a>(
    fs: &'a dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow: bool,
) -> Result<FusePublicationTarget<'a>, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = follow;
    resolve_fuse_publication_target(fs, &stream_string_to_bytes(path), &options)
}

fn present<'a>(target: &'a FusePublicationTarget<'_>, path: &str) -> Result<&'a FuseEntry, String> {
    target
        .entry
        .as_ref()
        .ok_or_else(|| format!("ENOENT: no such file or directory, lstat '{path}'"))
}

fn different(
    fs: &dyn FuseFileSystem,
    left: FuseInode,
    right: FuseInode,
    controls: &FuseOptions<'_>,
) -> Result<bool, String> {
    fs.same_inode(left, right, controls)?
        .map(|same| !same)
        .ok_or_else(|| "ENOTSUP: copy requires authoritative inode comparison".into())
}

#[derive(Default)]
struct CopyLinks<'a> {
    first: Vec<(
        Rc<FusePublicationTarget<'a>>,
        String,
        Rc<FusePublicationTarget<'a>>,
    )>,
    targets: BTreeMap<String, Rc<FusePublicationTarget<'a>>>,
}
#[derive(Default)]
struct CopySettings<'a> {
    one_file_system: bool,
    root_identity: Option<EntryIdentity>,
    links: Option<CopyLinks<'a>>,
    symbolic_cwd: Option<String>,
    hard_link: bool,
    attributes_only: bool,
    recursive: bool,
    parents: bool,
    no_clobber: bool,
    update_only: bool,
    archive: bool,
    dereference: char,
    mode: bool,
    umask: u32,
    timestamps: bool,
    force: bool,
    remove_destination: bool,
    backup: Option<(BackupMode, String)>,
}

impl CopySettings<'_> {
    fn skip_existing(&self, source: &FileStat, target: &FileStat) -> bool {
        self.no_clobber
            || self.update_only
                && source.kind != VfsEntryKind::Directory
                && target.kind != VfsEntryKind::Directory
                && source.mtime_ms <= target.mtime_ms
    }
}

struct CopyReport<'a, 'fs> {
    answers: Option<PromptAnswers<'a>>,
    verbose: bool,
    stdout: String,
    stderr: String,
    declined: bool,
    destinations: BTreeMap<String, Rc<FusePublicationTarget<'fs>>>,
}

impl CopyReport<'_, '_> {
    fn confirm(&mut self, dst: &str) -> Result<bool, String> {
        let Some(lines) = self.answers.as_mut() else {
            return Ok(true);
        };
        self.stderr
            .push_str(&format!("cp: overwrite {}? ", shell_quoted_operand(dst)));
        let yes = lines.yes(false)?;
        self.declined |= !yes;
        Ok(yes)
    }

    fn copied(&mut self, (src, dst): (&str, &str), backup: Option<&str>) {
        if self.verbose {
            self.stdout.push_str(&format!(
                "{} -> {}",
                shell_quoted_operand(src),
                shell_quoted_operand(dst)
            ));
            if let Some(backup) = backup {
                self.stdout
                    .push_str(&format!(" (backup: {})", shell_quoted_operand(backup)));
            }
            self.stdout.push('\n');
        }
    }
}

enum CopyPass<'a, 'b, 'fs> {
    Admit {
        planned: Option<Rc<FusePublicationTarget<'fs>>>,
    },
    Publish(&'a mut CopyReport<'b, 'fs>),
}
fn change_metadata(
    fs: &dyn FuseFileSystem,
    ino: FuseInode,
    atomic: bool,
    changes: FuseAttributes,
    entries: &[FuseEntryBinding],
    ancestors: &[FuseAncestorBinding],
    observations: &[crate::vfs::fuse::FuseAtomicObservation],
    controls: &FuseOptions<'_>,
) -> Result<(), String> {
    if changes == FuseAttributes::default() {
        return Ok(());
    }
    let expected = if atomic {
        Some(
            fs.getattr(ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
                .revision
                .ok_or("ENOTSUP: copied metadata has no conditional revision")?,
        )
    } else {
        None
    };
    run_fuse_future(fs.setattr(
        ino,
        &changes,
        None,
        &FuseSetattrOptions {
            expected,
            mutation: FuseMutationOptions {
                operation: controls.clone(),
                entries: if atomic { entries } else { &[] },
                ancestors: if atomic { ancestors } else { &[] },
                observations: if atomic { observations } else { &[] },
            },
        },
    ))?;
    Ok(())
}

fn copy_ordinary_file(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    input: &FuseEntry,
    target: &FusePublicationTarget<'_>,
    settings: &CopySettings<'_>,
    attrs: &FuseAttributes,
    controls: &FuseOptions<'_>,
) -> Result<FuseEntry, String> {
    use crate::vfs::fuse::{FuseReleaseOptions, FuseWriteOperation};
    use crate::vfs::fuse_runtime::{FuseOutputStream, open_resolved};
    let bytes = if settings.attributes_only {
        Vec::new()
    } else {
        crate::commands::read_retained_file(fs, budget, input, controls, None)?
    };
    let mut resolution = budget.fuse_path_options(".")?;
    resolution.root = Some(target.parent);
    resolution.follow_final = false;
    let options = OpenFuseOutputOptions {
        resolution,
        flag: FuseCreateFlag::WriteExclusive,
        mode: Some(input.stat.metadata.mode & if settings.mode { 0o7777 } else { 0o777 & !settings.umask }),
        write_operation: Some(FuseWriteOperation::Write),
        ..Default::default()
    };
    let mut opened = if let Some(old) = &target.entry {
        if old.stat.metadata.kind != VfsEntryKind::File {
            return Err("ENOTSUP: ordinary copy needs a regular destination".into());
        }
        let mut current = resolve_fuse_path(fs, &target.name, &options.resolution)?;
        let verify = different(fs, old.ino, current.entry.ino, controls).and_then(|different| {
            if different { return Err("EAGAIN: copy destination changed".into()); }
            if let Some(expected) = &old.stat.revision {
                if let Err(error) = fs.getattr(current.entry.ino, None, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(expected.clone()),
                }) && !error.starts_with("ENOTSUP:") {
                    return Err(error);
                }
            }
            Ok(())
        });
        if let Err(error) = verify {
            return combine_cleanup(Err(error), current.forget());
        }
        run_fuse_future(open_resolved(
            fs,
            current,
            &FuseOpenOptions {
                access: FuseAccess::Write,
                synchronization: None,
                write_operation: Some(FuseWriteOperation::Write),
                special: None,
            },
            controls,
        ))?
    } else {
        run_fuse_future(open_fuse_output(fs, &target.name, &options))?
    };
    let ino = opened.path.entry.ino;
    let receipt = match fs.lookup(target.parent, &target.name, controls) {
        Ok(receipt) => receipt,
        Err(e) => {
            return combine_cleanup(
                Err(e),
                opened.release(&FuseReleaseOptions { discard: true }),
            );
        }
    };
    let result = (|| {
        if different(fs, ino, receipt.ino, controls)? {
            return Err("EAGAIN: copied file was replaced".into());
        }
        if target.entry.is_some() && !settings.attributes_only {
            run_fuse_future(fs.setattr(
                ino,
                &FuseAttributes {
                    size: Some(0),
                    ..Default::default()
                },
                Some(opened.fh),
                &FuseSetattrOptions {
                    mutation: FuseMutationOptions {
                        operation: controls.clone(),
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ))?;
        }
        Ok(())
    })();
    let mut output = FuseOutputStream::from_opened(opened, options, 0);
    let result = result.and_then(|()| {
        for chunk in bytes.chunks(65_536) {
            budget.tick_fs_op()?;
            output.push(chunk)?;
        }
        if attrs != &FuseAttributes::default() {
            run_fuse_future(fs.setattr(
                ino,
                attrs,
                Some(output.file().fh),
                &FuseSetattrOptions {
                    mutation: FuseMutationOptions {
                        operation: controls.clone(),
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ))?;
        }
        Ok(())
    });
    if let Err(e) = run_fuse_future(output.finish(result)) {
        return combine_cleanup(Err(e), fs.forget(receipt.ino, 1));
    }
    Ok(receipt)
}

fn copy_leaf(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    settings: &CopySettings<'_>,
    source: &FusePublicationTarget<'_>,
    link: &FusePublicationTarget<'_>,
    target: &FusePublicationTarget<'_>,
    backup: Option<&FusePublicationTarget<'_>>,
    previous: Option<&FusePublicationTarget<'_>>,
    symbolic: Option<&[u8]>,
    replace: bool,
    controls: &FuseOptions<'_>,
) -> Result<FuseEntry, String> {
    let entry = source
        .entry
        .as_ref()
        .ok_or("ENOENT: copy source vanished")?;
    let st = &entry.stat;
    let mut entries = Vec::new();
    let mut ancestors = parent_bindings(target).to_vec();
    let mut observations = Vec::new();
    let original_link = (!std::ptr::eq(source, link)).then_some(link);
    for held in std::iter::once(source).chain(original_link).chain(previous) {
        // A retained character device is a stream, not a versioned file snapshot.
        if std::ptr::eq(held, source)
            && st.metadata.kind == VfsEntryKind::Character
            && !settings.hard_link
            && previous.is_none()
            && symbolic.is_none()
        {
            continue;
        }
        let binding = held.entry_binding()?;
        let mut boundaries = Vec::new();
        match source_observations(fs, &binding, &held.ancestors, &mut boundaries) {
            Ok(mut guard) => {
                observations.append(&mut guard);
                ancestors.append(&mut boundaries);
            }
            Err(error) if error.starts_with("ENOTSUP:") => {
                entries.push(binding);
                ancestors.extend_from_slice(&held.ancestors);
            }
            Err(error) => return Err(error),
        }
    }
    if let Some(backup) = backup {
        ancestors.extend_from_slice(parent_bindings(backup));
    }
    let mutation = || FuseMutationOptions {
        operation: controls.clone(),
        entries: &entries,
        ancestors: &ancestors,
        observations: &observations,
    };
    let existing = target.entry.as_ref();
    let owner = fs.getattr(target.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
    let atomic = owner.atomic_publication;
    let expected = target.expected_revision()?;
    let attrs = FuseAttributes {
        mode: settings.mode.then_some(st.metadata.mode & 0o7777),
        atime_ns: if settings.timestamps {
            st.atime_ns
        } else {
            None
        },
        mtime_ns: if settings.timestamps {
            st.mtime_ns
        } else {
            None
        },
        ..Default::default()
    };
    // Ordinary exclusive creation retains the parent and never replaces a competing name.
    if !atomic && existing.is_none() && backup.is_none() {
        let mutation = FuseMutationOptions {
            operation: controls.clone(),
            ..Default::default()
        };
        if settings.hard_link || previous.is_some() {
            let from = previous.and_then(|p| p.entry.as_ref()).unwrap_or(entry);
            return run_fuse_future(fs.link(
                from.ino,
                target.parent,
                &target.name,
                &FuseLinkOptions {
                    expected: FuseExpected::Absent,
                    mutation,
                    ..Default::default()
                },
            ));
        }
        if let Some(text) = symbolic {
            return run_fuse_future(fs.symlink(target.parent, &target.name, text, &mutation));
        }
    }
    let backup = backup
        .map(|b| {
            Ok::<_, String>(FusePublicationBackup {
                mutation: FuseMutationOptions {
                    operation: controls.clone(),
                    ancestors: parent_bindings(b),
                    ..Default::default()
                },
                parent: b.parent,
                name: b.name.clone(),
                expected: b.expected_revision()?,
                rename: true,
            })
        })
        .transpose()?;
    if settings.hard_link || previous.is_some() {
        let from = previous.and_then(|p| p.entry.as_ref()).unwrap_or(entry);
        return run_fuse_future(fs.link(
            from.ino,
            target.parent,
            &target.name,
            &FuseLinkOptions {
                mutation: mutation(),
                expected: expected.map_or(FuseExpected::Absent, FuseExpected::Revision),
                backup,
            },
        ));
    }
    if let Some(text) = symbolic {
        return run_fuse_future(fs.publish_symlink(
            target.parent,
            &target.name,
            text,
            &FusePublicationOptions {
                mutation: mutation(),
                expected,
                backup,
                ..Default::default()
            },
        ));
    }
    if settings.attributes_only
        && !replace
        && backup.is_none()
        && let Some(current) = existing
    {
        let mut metadata_entries = entries.clone();
        metadata_entries.push(target.entry_binding()?);
        change_metadata(
            fs,
            current.ino,
            atomic,
            attrs,
            &metadata_entries,
            &ancestors,
            &observations,
            controls,
        )?;
        let updated = fs.lookup(target.parent, &target.name, controls)?;
        let verified = different(fs, current.ino, updated.ino, controls).and_then(|changed| {
            if changed {
                Err("EAGAIN: copied metadata target changed".into())
            } else {
                Ok(())
            }
        });
        if let Err(error) = verified {
            return combine_cleanup(Err(error), fs.forget(updated.ino, 1));
        }
        return Ok(updated);
    }
    if backup.is_none() && (!replace || existing.is_none()) {
        return copy_ordinary_file(fs, budget, entry, target, settings, &attrs, controls);
    }
    let options = FusePublicationOptions {
        mutation: mutation(),
        expected,
        max_bytes: Some(if settings.attributes_only {
            0
        } else {
            budget.limits.max_input_bytes as u64
        }),
        mode: if settings.mode || replace || backup.is_some() || existing.is_none() {
            Some(st.metadata.mode & if settings.mode { 0o7777 } else { 0o777 & !settings.umask })
        } else {
            existing.map(|existing| existing.stat.metadata.mode & 0o7777)
        },
        atime_ns: attrs.atime_ns,
        mtime_ns: attrs.mtime_ns,
        preserve_identity: existing.is_some() && !replace && backup.is_none(),
        backup,
        ..Default::default()
    };
    let bytes: Box<dyn FuseByteSource + '_> = if settings.attributes_only {
        Box::new(crate::commands::FuseBytesSource::new(&[]))
    } else if st.metadata.kind == VfsEntryKind::Character {
        Box::new(crate::commands::FuseBytesSource::new(
            crate::commands::read_retained_file(fs, budget, entry, controls, None)?,
        ))
    } else {
        open_copy_source(fs, entry, budget)?
    };
    Ok(run_fuse_future(fs.publish(target.parent, &target.name, bytes, &options))?.entry)
}
fn copy_entry<'a>(
    src: &str,
    dst: &str,
    display: (&str, &str),
    fs: &'a dyn FuseFileSystem,
    settings: &mut CopySettings<'a>,
    mut pass: CopyPass<'_, '_, 'a>,
    ancestors: &mut Vec<(FuseInode, Option<FuseInode>)>,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let resolution = budget.fuse_path_options(src)?;
    let controls = &resolution.operation;
    let link = Rc::new(observed(fs, budget, src, false).map_err(|e| copy_error(&e, "lstat", src))?);
    let link_entry = present(&link, src)?;
    if let Some((parent, _)) = ancestors.last()
        && different(fs, *parent, link.parent, controls)?
    {
        return Err(format!("EAGAIN: recursive copy source changed '{src}'"));
    }
    let symlink = link_entry.stat.metadata.kind == VfsEntryKind::Symlink;
    let preserve_link = symlink
        && (settings.dereference == 'P' || settings.dereference == 'H' && !ancestors.is_empty());
    let source = if symlink && !preserve_link {
        Rc::new(observed(fs, budget, src, true).map_err(|e| copy_error(&e, "stat", src))?)
    } else {
        link.clone()
    };
    let input = present(&source, src).map_err(|e| copy_error(&e, "stat", src))?;
    let st = &input.stat.metadata;
    let directory = st.kind == VfsEntryKind::Directory;
    if directory && !settings.recursive {
        return Err(format!("EISDIR: omitting directory (use -R) '{src}'"));
    }
    if settings.parents && ancestors.is_empty() && matches!(pass, CopyPass::Publish(_)) {
        let parent = crate::vfs::dirname_posix_path(dst);
        run_fuse_future(mkdir_fuse_path(
            fs,
            &stream_string_to_bytes(&parent),
            &FuseMkdirPathOptions {
                resolution: budget.fuse_path_options(&parent)?,
                recursive: true,
                mode: Some(0o777 & !settings.umask),
            },
        ))
        .map_err(|e| copy_error(&e, "mkdir", &parent))?;
    }
    let prospective = match &pass {
        CopyPass::Admit { planned } => planned.clone(),
        CopyPass::Publish(_) => None,
    };
    let direct =
        match &prospective {
            Some(route) => route.clone(),
            None => Rc::new(observed(fs, budget, dst, false).map_err(|e| {
                copy_error(&e, if directory { "mkdir" } else { "writeStream" }, dst)
            })?),
        };
    if let Some((_, Some(parent))) = ancestors.last()
        && different(fs, *parent, direct.parent, controls)?
    {
        return Err(format!(
            "EAGAIN: recursive copy destination changed '{dst}'"
        ));
    }
    let link_mode = settings.symbolic_cwd.is_some() || settings.hard_link;
    let mut previous = None;
    if !directory && let Some(links) = &settings.links {
        for (prior_source, path, saved) in &links.first {
            if !different(fs, input.ino, present(prior_source, src)?.ino, controls)? {
                previous = Some((path.clone(), saved.clone()));
                break;
            }
        }
    }
    let dereference = !link_mode
        && !preserve_link
        && previous.is_none()
        && !(settings.remove_destination && !directory);
    let direct_entry = prospective
        .is_none()
        .then(|| direct.entry.as_ref())
        .flatten();
    let target = if dereference
        && direct_entry.is_some_and(|entry| entry.stat.metadata.kind == VfsEntryKind::Symlink)
    {
        let target =
            Rc::new(observed(fs, budget, dst, true).map_err(|e| copy_error(&e, "realpath", dst))?);
        present(&target, dst).map_err(|e| copy_error(&e, "realpath", dst))?;
        target
    } else {
        direct.clone()
    };
    let existing = prospective
        .is_none()
        .then(|| target.entry.as_ref())
        .flatten();
    if let Some(old) = existing {
        if settings.force
            && let Some((mode, suffix)) = &settings.backup
            && link_entry.stat.metadata.kind == VfsEntryKind::File
            && direct_entry.is_some_and(|entry| entry.stat.metadata.kind == VfsEntryKind::File)
            && same_binding(fs, &source, &direct, controls)?
        {
            // GNU's force-backup exception copies to the backup name, leaving
            // the original directory entry and inode untouched.
            let (path, _) = backup_path(dst, *mode, suffix, fs, budget)?;
            let backup_display = format!("{}{}", display.1, &path[dst.len()..]);
            let backup = settings.backup.take();
            let result = copy_entry(
                src,
                &path,
                (display.0, &backup_display),
                fs,
                settings,
                pass,
                ancestors,
                budget,
            );
            settings.backup = backup;
            return result;
        }
        // Backing up a distinct regular-file name retains the shared inode and
        // publishes a new destination. The same entry requires the exception above.
        if !different(fs, input.ino, old.ino, controls)?
            && (settings.backup.is_none()
                || link_entry.stat.metadata.kind != VfsEntryKind::File
                || !direct_entry.is_some_and(|entry| entry.stat.metadata.kind == VfsEntryKind::File)
                || same_binding(fs, &source, &direct, controls)?)
        {
            return Err(format!(
                "{} and {} are the same file",
                shell_quoted_operand(display.0),
                shell_quoted_operand(display.1)
            ));
        }
        if settings.skip_existing(st, &old.stat.metadata) {
            return Ok(());
        }
        if !directory && old.stat.metadata.kind == VfsEntryKind::Directory {
            return Err(format!("EISDIR: illegal operation on a directory '{dst}'"));
        }
        if directory && old.stat.metadata.kind != VfsEntryKind::Directory {
            return Err(format!("ENOTDIR: not a directory '{dst}'"));
        }
        if !directory
            && let CopyPass::Publish(report) = &mut pass
            && !report.confirm(display.1)?
        {
            return Ok(());
        }
    }
    if let Some(prior) = settings.links.as_ref().and_then(|l| l.targets.get(dst))
        && different(fs, present(prior, src)?.ino, input.ino, controls)?
    {
        return Err(format!(
            "will not overwrite just-created '{}' with '{}'",
            display.1, display.0
        ));
    }
    if !directory
        && ancestors.is_empty()
        && !matches!(settings.backup, Some((BackupMode::Numbered, _)))
        && let CopyPass::Publish(report) = &pass
        && let Some(prior) = report.destinations.get(dst)
        && different(fs, present(prior, src)?.ino, input.ino, controls)?
    {
        return Err(format!(
            "will not overwrite just-created {} with {}",
            shell_quoted_operand(display.1),
            shell_quoted_operand(display.0)
        ));
    }
    if preserve_link && settings.timestamps && !settings.archive {
        return Err(format!("ENOTSUP: operation not supported, utimes '{dst}'"));
    }
    if !directory
        && let Some(cwd) = &settings.symbolic_cwd
        && !display.0.starts_with('/')
    {
        let cwd = resolve_operand(fs, budget, cwd, true)?;
        if prospective.is_some() || different(fs, cwd.entry.ino, direct.parent, controls)? {
            return Err("can make relative symbolic links only in current directory".into());
        }
    }
    if !directory
        && (link_mode || previous.is_some())
        && let Some(old) = direct_entry
        && (!different(fs, input.ino, old.ino, controls)?
            || !different(fs, link_entry.ino, old.ino, controls)?)
    {
        let kind = if previous.is_some() {
            "hard-link"
        } else {
            "link"
        };
        return Err(format!(
            "ENOTSUP: {kind} copy unlink lacks authoritative distinctness '{dst}'"
        ));
    }
    let mut link_source = None;
    if !directory && (settings.hard_link || previous.is_some()) {
        let (from_name, from) = previous
            .as_ref()
            .map_or((src, &source), |(path, prior)| (path.as_str(), prior));
        fs.check_link(
            from.parent,
            &from.name,
            direct.parent,
            &direct.name,
            controls,
        )
        .map_err(|e| {
            if e.starts_with("ENOTSUP:") {
                format!("ENOTSUP: operation not supported, cp '{from_name}'")
            } else {
                e
            }
        })?;
        if let Some((name, saved)) = previous.as_ref()
            && matches!(pass, CopyPass::Publish(_))
        {
            let first = observed(fs, budget, name, false)?;
            if different(
                fs,
                present(saved, name)?.ino,
                present(&first, name)?.ino,
                controls,
            )? {
                return Err(format!(
                    "ENOTSUP: copied hard-link source changed, cp '{name}'"
                ));
            }
            if let Some(old) = direct_entry
                && !different(fs, present(saved, name)?.ino, old.ino, controls)?
            {
                return Ok(());
            }
            link_source = Some(first);
        }
    }
    if previous.is_none()
        && preserve_link
        && !link_mode
        && settings.attributes_only
        && existing.is_some()
        && settings.backup.is_none()
        && !settings.remove_destination
    {
        return Err(format!("EEXIST: file already exists, symlink '{dst}'"));
    }
    let mut saved_target = None;
    let mut backup_display = None;
    if directory {
        for (prior, _) in ancestors.iter() {
            if !different(fs, input.ino, *prior, controls)? {
                return Err(format!(
                    "ELOOP: too many symbolic links encountered '{src}'"
                ));
            }
        }
        for ancestor in std::iter::once(target.parent).chain(target.ancestors.iter().map(|a| a.ino))
        {
            if !different(fs, input.ino, ancestor, controls)? {
                return Err(if ancestors.is_empty() {
                    format!(
                        "cannot copy a directory, '{}', into itself, '{}'",
                        display.0, display.1
                    )
                } else {
                    format!("EINVAL: cannot copy a directory into itself '{dst}'")
                });
            }
        }
        let publish = matches!(pass, CopyPass::Publish(_));
        let created = existing.is_none();
        let mode = st.mode & 0o777 & if settings.mode { !0 } else { !settings.umask };
        let dirs = if publish && created {
            let atomic = fs
                .getattr(target.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
                .atomic_publication;
            Some(
                run_fuse_future(fs.mkdir(
                    target.parent,
                    &target.name,
                    Some(mode | 0o700),
                    &FuseMkdirOptions {
                        mutation: FuseMutationOptions {
                            operation: controls.clone(),
                            ancestors: if atomic {
                                parent_bindings(&target)
                            } else {
                                &[]
                            },
                            ..Default::default()
                        },
                        expected: FuseExpected::Absent,
                        ..Default::default()
                    },
                ))
                .map_err(|e| copy_error(&e, "mkdir", dst))?
                .entry,
            )
        } else {
            None
        };
        if dirs.is_some() && let CopyPass::Publish(report) = &mut pass {
            report.copied(display, None);
        }
        let output = dirs.as_ref().or(existing).map(|e| e.ino);
        if ancestors.is_empty() {
            settings.root_identity = st.identity.clone();
        }
        let crosses = settings.one_file_system
            && !ancestors.is_empty()
            && settings
                .root_identity
                .as_ref()
                .zip(st.identity.as_ref())
                .is_some_and(|(root, child)| !root.same_filesystem(child));
        ancestors.push((input.ino, output));
        let copied = (|| {
            if crosses {
                return Ok(());
            }
            let revision = fs.getattr(input.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?.revision;
            let mut children = retained_directory_entries(fs, budget, input)
                .map_err(|e| copy_error(&e, "readdir", src))?
                .into_iter()
                .map(|child| bytes_to_stream_string(&child.name))
                .collect::<Vec<_>>();
            children.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            if let Some(expected) = revision {
                if let Err(error) = fs.getattr(input.ino, None, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(expected),
                }) && !error.starts_with("ENOTSUP:") {
                    return Err(error);
                }
            }
            for name in children {
                let child = match &mut pass {
                    CopyPass::Publish(report) => CopyPass::Publish(report),
                    CopyPass::Admit { .. } => CopyPass::Admit {
                        planned: created.then(|| target.clone()),
                    },
                };
                copy_entry(
                    &child_disp_path(src, &name),
                    &child_disp_path(dst, &name),
                    (
                        &child_disp_path(display.0, &name),
                        &child_disp_path(display.1, &name),
                    ),
                    fs,
                    settings,
                    child,
                    ancestors,
                    budget,
                )?;
            }
            Ok(())
        })();
        ancestors.pop();
        let finish = (|| {
            if publish && let Some(ino) = output {
                let attrs = FuseAttributes {
                    mode: (created && mode & 0o700 != 0o700 || copied.is_ok() && settings.mode)
                        .then_some(mode),
                    atime_ns: if copied.is_ok() && settings.timestamps {
                        input.stat.atime_ns
                    } else {
                        None
                    },
                    mtime_ns: if copied.is_ok() && settings.timestamps {
                        input.stat.mtime_ns
                    } else {
                        None
                    },
                    ..Default::default()
                };
                if attrs != FuseAttributes::default() {
                    let current = observed(fs, budget, dst, true)?;
                    if different(fs, ino, present(&current, dst)?.ino, controls)? {
                        return Err(format!("EAGAIN: copied directory changed '{dst}'"));
                    }
                    let entries = [current.entry_binding()?];
                    change_metadata(
                        fs,
                        ino,
                        fs.getattr(current.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
                            .atomic_publication,
                        attrs,
                        &entries,
                        &current.ancestors,
                        &[],
                        controls,
                    )?;
                }
            }
            Ok(())
        })();
        let cleanup = dirs.map_or(Ok(()), |d| fs.forget(d.ino, 1));
        combine_cleanup(copied, combine_cleanup(finish, cleanup))?;
    } else if matches!(pass, CopyPass::Publish(_)) {
        let backup = if let Some((mode, suffix)) = &settings.backup
            && direct_entry.is_some()
        {
            let (path, numbered) = backup_path(dst, *mode, suffix, fs, budget)?;
            backup_display = Some(format!("{}{}", display.1, &path[dst.len()..]));
            let backup = observed(fs, budget, &path, false)?;
            if same_binding(fs, &direct, &backup, controls)? {
                return Err(format!("EEXIST: backup aliases the destination '{path}'"));
            }
            if let Some(b) = &backup.entry {
                if let Some(old) = direct_entry
                    && !different(fs, old.ino, b.ino, controls)?
                {
                    return Err(format!("EEXIST: backup aliases the destination '{path}'"));
                }
                if numbered {
                    return Err(format!("EEXIST: numbered backup already exists '{path}'"));
                }
                let followed = observed(fs, budget, &path, true)?;
                for candidate in std::iter::once(b).chain(followed.entry.iter()) {
                    // Replacing a distinct hard-link name leaves the retained
                    // source binding intact. Publication still guards its revision.
                    if (!different(fs, candidate.ino, input.ino, controls)?
                        || !different(fs, candidate.ino, link_entry.ino, controls)?)
                        && (b.stat.metadata.kind != VfsEntryKind::File
                            || same_binding(fs, &backup, &source, controls)?
                            || same_binding(fs, &backup, &link, controls)?)
                    {
                        return Err(format!("EINVAL: backup would destroy source '{path}'"));
                    }
                }
            }
            Some(backup)
        } else {
            None
        };
        let symbolic = if settings.symbolic_cwd.is_some() {
            Some(stream_string_to_bytes(display.0))
        } else if preserve_link {
            Some(fs.readlink(input.ino, controls)?)
        } else {
            None
        };
        let force_replace = !settings.attributes_only
            && settings.force
            && existing.is_some_and(|e| {
                e.stat.permissions
                    && e.stat.metadata.mode & 0o200 == 0
                    && e.stat.metadata.mode & 0o170000 != 0o020000
            });
        // Preserving source links must not overwrite unrelated destination aliases.
        let replace = settings.remove_destination
            || force_replace
            || (!settings.attributes_only
                && settings.links.is_some()
                && existing.is_some_and(|e| e.stat.metadata.nlink.is_some_and(|n| n > 1)));
        let actual = if replace
            || backup.is_some()
            || symbolic.is_some()
            || settings.hard_link
            || previous.is_some()
        {
            &direct
        } else {
            &target
        };
        let receipt = copy_leaf(
            fs,
            budget,
            settings,
            &source,
            &link,
            actual,
            backup.as_ref(),
            link_source.as_ref(),
            symbolic.as_deref(),
            replace,
            controls,
        )
        .map_err(|e| {
            if settings.hard_link || previous.is_some() {
                hard_link_error(&e, src, dst)
            } else if e.starts_with("EACCES:") {
                copy_error(
                    &e,
                    if symbolic.is_some() {
                        "symlink"
                    } else {
                        "writeStream"
                    },
                    dst,
                )
            } else {
                e
            }
        })?;
        let retain = (|| {
            if settings.links.is_some() && previous.is_none() {
                let saved = Rc::new(observed(fs, budget, dst, false)?);
                if different(fs, present(&saved, dst)?.ino, receipt.ino, controls)? {
                    return Err(format!("EAGAIN: copied hard-link source changed '{dst}'"));
                }
                saved_target = Some(saved);
            }
            Ok(())
        })();
        combine_cleanup(retain, fs.forget(receipt.ino, 1))?;
    }
    if !directory && let Some(links) = &mut settings.links {
        if previous.is_none() {
            links.first.push((
                source.clone(),
                dst.to_owned(),
                saved_target.unwrap_or(direct),
            ));
        }
        links.targets.insert(dst.to_owned(), source.clone());
    }
    if !directory && let CopyPass::Publish(report) = pass {
        if ancestors.is_empty() {
            report.destinations.insert(dst.to_owned(), source);
        }
        report.copied(display, backup_display.as_deref());
    }
    Ok(())
}
pub(super) fn cmd_cp(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut operands: Vec<String> = Vec::new();
    let mut end_opts = false;
    let mut overwrite: Option<char> = None;
    let mut hard_link = false;
    let mut sym_link = false;
    let mut verbose = false;
    let mut no_target_dir = false;
    let mut target_dir: Option<String> = None;
    let mut t_count = 0usize;
    let mut backup_flag = false;
    let mut suffix_flag = false;
    let mut backup_control: Option<String> = None;
    let mut backup_suffix = env
        .get("SIMPLE_BACKUP_SUFFIX")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "~".to_string());
    let mut deref_opt: Option<char> = None;
    let mut settings = CopySettings {
        umask: env.get("\0umask").and_then(|s| u32::from_str_radix(s, 8).ok()).unwrap_or(0o022),
        ..Default::default()
    };
    let mut preserve_links = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !end_opts && a == "--" {
            end_opts = true;
            i += 1;
            continue;
        }
        if !end_opts && (a == "-S" || a == "--suffix") && i + 1 < args.len() {
            backup_suffix = args[i + 1].clone();
            suffix_flag = true;
            i += 2;
            continue;
        }
        if !end_opts && (a == "-t" || a == "--target-directory") && i + 1 < args.len() {
            target_dir = Some(args[i + 1].clone());
            t_count += 1;
            i += 2;
            continue;
        }
        if !end_opts && a.starts_with('-') && a != "-" {
            if a == "--no-clobber" {
                overwrite = Some('n');
            } else if a == "--interactive" {
                overwrite = Some('i');
            } else if a == "--force" {
                settings.force = true;
            } else if a == "--update" {
                settings.update_only = true;
            } else if a == "--link" {
                hard_link = true;
            } else if a == "--symbolic-link" {
                sym_link = true;
            } else if a == "--verbose" {
                verbose = true;
            } else if a == "--no-target-directory" {
                no_target_dir = true;
            } else if let Some(td) = a.strip_prefix("--target-directory=") {
                target_dir = Some(td.to_string());
                t_count += 1;
            } else if a == "--dereference" {
                deref_opt = Some('L');
            } else if a == "--no-dereference" {
                deref_opt = Some('P');
            } else if a == "--archive" {
                settings.archive = true;
                settings.recursive = true;
                deref_opt = Some('P');
                preserve_links = true;
                settings.mode = true;
                settings.timestamps = true;
            } else if a == "--preserve" {
                settings.mode = true;
                settings.timestamps = true;
            } else if a == "--no-preserve=mode" {
                settings.mode = false;
            } else if let Some(attrs) = a.strip_prefix("--preserve=") {
                for attr in attrs.split(',') {
                    match attr {
                        "mode" => settings.mode = true,
                        "timestamps" => settings.timestamps = true,
                        "ownership" => {}
                        "links" => preserve_links = true,
                        "all" | "context" | "xattr" => {
                            return err_out(&format!("cp: preserving {attr} is unavailable\n"), 1);
                        }
                        _ => {
                            return err_out(
                                &format!("cp: invalid argument '{attr}' for 'preserve'\n"),
                                2,
                            );
                        }
                    }
                }
            } else if a == "--remove-destination" {
                settings.remove_destination = true;
            } else if a == "--attributes-only" {
                settings.attributes_only = true;
            } else if a == "--one-file-system" {
                settings.one_file_system = true;
            } else if a == "--recursive" {
                settings.recursive = true;
            } else if a == "--parents" {
                settings.parents = true;
            } else if let Some(ctrl) = a.strip_prefix("--backup=") {
                backup_control = Some(ctrl.to_string());
            } else if a == "--backup" {
                backup_flag = true;
            } else if let Some(s) = a.strip_prefix("--suffix=") {
                backup_suffix = s.to_string();
                suffix_flag = true;
            } else if !a.starts_with("--") {
                let chars: Vec<char> = a[1..].chars().collect();
                let mut j = 0usize;
                while j < chars.len() {
                    match chars[j] {
                        'n' => overwrite = Some('n'),
                        'i' => overwrite = Some('i'),
                        'f' => settings.force = true,
                        'p' => {
                            settings.mode = true;
                            settings.timestamps = true;
                        }
                        'x' => settings.one_file_system = true,
                        'u' => settings.update_only = true,
                        'l' => hard_link = true,
                        's' => sym_link = true,
                        'b' => backup_flag = true,
                        'v' => verbose = true,
                        'T' => no_target_dir = true,
                        't' => {
                            t_count += 1;
                            let rest: String = chars[j + 1..].iter().collect();
                            if !rest.is_empty() {
                                target_dir = Some(rest);
                            } else if i + 1 < args.len() {
                                i += 1;
                                target_dir = Some(args[i].clone());
                            } else {
                                return err_out("cp: option requires an argument -- 't'\n", 2);
                            }
                            break;
                        }
                        'S' => {
                            suffix_flag = true;
                            let rest: String = chars[j + 1..].iter().collect();
                            if !rest.is_empty() {
                                backup_suffix = rest;
                            } else if i + 1 < args.len() {
                                i += 1;
                                backup_suffix = args[i].clone();
                            } else {
                                return err_out("cp: option requires an argument -- 'S'\n", 2);
                            }
                            break;
                        }
                        'r' | 'R' => settings.recursive = true,
                        'a' => {
                            settings.archive = true;
                            settings.recursive = true;
                            deref_opt = Some('P');
                            preserve_links = true;
                            settings.mode = true;
                            settings.timestamps = true;
                        }
                        'd' => {
                            deref_opt = Some('P');
                            preserve_links = true;
                        }
                        'P' => deref_opt = Some('P'),
                        'L' => deref_opt = Some('L'),
                        'H' => deref_opt = Some('H'),
                        ch => return err_out(&format!("cp: invalid option -- '{ch}'\n"), 2),
                    }
                    j += 1;
                }
            } else {
                return err_out(&format!("cp: unrecognized option '{a}'\n"), 2);
            }
            i += 1;
            continue;
        }
        operands.push(a.clone());
        i += 1;
    }
    let no_clobber = overwrite == Some('n');
    let interactive = overwrite == Some('i');
    if t_count > 1 {
        return err_out("cp: multiple target directories specified\n", 2);
    }
    if hard_link && sym_link {
        return err_out("cp: cannot make both hard and symbolic links\n", 2);
    }
    if target_dir.is_some() && no_target_dir {
        return err_out(
            "cp: cannot combine --target-directory and --no-target-directory\n",
            2,
        );
    }
    if no_target_dir && operands.len() != 2 {
        return err_out("cp: invalid number of operands with -T\n", 2);
    }
    let eff_operands: Vec<String> = if let Some(ref td) = target_dir {
        let mut v = operands;
        v.push(td.clone());
        v
    } else {
        operands
    };
    if eff_operands.len() < 2 {
        return err_out("cp: missing operand\n", 2);
    }
    let control = backup_control.as_deref().or_else(|| {
        (backup_flag || suffix_flag).then(|| {
            env.get("VERSION_CONTROL")
                .map(String::as_str)
                .unwrap_or("existing")
        })
    });
    let backup_mode = match parse_backup_control(control) {
        Ok(mode) => mode,
        Err(e) => return err_out(&format!("cp: {e}\n"), 2),
    };
    if backup_mode != BackupMode::None && no_clobber {
        return err_out(
            "cp: options --backup and --no-clobber are mutually exclusive\n",
            2,
        );
    }
    let deref_mode = deref_opt.unwrap_or(if settings.recursive { 'P' } else { 'H' });
    settings.symbolic_cwd = sym_link.then(|| cwd.to_owned());
    settings.hard_link = hard_link;
    settings.dereference = deref_mode;
    settings.no_clobber = no_clobber;
    if backup_mode != BackupMode::None {
        settings.backup = Some((backup_mode, backup_suffix));
    }
    let dst_raw = eff_operands.last().unwrap();
    let dst_operand = match command_operand(cwd, dst_raw) {
        Ok(p) => p,
        Err(e) => return err_out(&format!("cp: {e}\n"), 1),
    };
    let dst_base = dst_operand;
    let dst_is_dir = !no_target_dir
        && match optional_operand_stat(fs, budget, &dst_base, true) {
            Ok(stat) => stat.is_some_and(|s| s.metadata.kind == VfsEntryKind::Directory),
            Err(e) => return err_out(&format!("cp: {}\n", copy_error(&e, "stat", &dst_base)), 1),
        };
    if settings.parents && !dst_is_dir {
        return err_out("cp: with --parents, the destination must be a directory\n", 1);
    }
    if (target_dir.is_some() || eff_operands.len() > 2) && !dst_is_dir {
        return err_out(&format!("cp: target '{dst_raw}' is not a directory\n"), 1);
    }
    let mut report = CopyReport {
        answers: interactive.then(|| PromptAnswers::new(stdin)),
        verbose,
        stdout: String::new(),
        stderr: String::new(),
        declined: false,
        destinations: BTreeMap::new(),
    };
    let sources = &eff_operands[..eff_operands.len() - 1];
    let admission = preserve_links
        || sym_link
        || hard_link
        || settings.timestamps
            && !settings.archive
            && (deref_mode == 'P' || settings.recursive && deref_mode == 'H');
    let mut code = 0;
    for checking in [true, false] {
        if checking && !admission {
            continue;
        }
        settings.links = preserve_links.then(CopyLinks::default);
        for operand in sources {
            let result = (|| {
                let src = command_operand(cwd, operand)?;
                let name = if settings.parents {
                    operand.trim_start_matches('/').to_owned()
                } else {
                    basename_posix_path(&src)
                };
                let (dst, display) = if dst_is_dir {
                    (
                        child_disp_path(&dst_base, &name),
                        child_disp_path(dst_raw, &name),
                    )
                } else {
                    (dst_base.clone(), dst_raw.clone())
                };
                let pass = if checking {
                    CopyPass::Admit { planned: None }
                } else {
                    CopyPass::Publish(&mut report)
                };
                copy_entry(
                    &src,
                    &dst,
                    (operand, &display),
                    fs,
                    &mut settings,
                    pass,
                    &mut Vec::new(),
                    budget,
                )
            })();
            if let Err(error) = result {
                if checking {
                    if error.starts_with("ENOTSUP:")
                        || error.starts_with("EXDEV:")
                        || error == "can make relative symbolic links only in current directory"
                    {
                        return err_out(&format!("cp: {error}\n"), 1);
                    }
                } else {
                    report.stderr.push_str(&format!("cp: {error}\n"));
                    code = 1;
                }
            }
        }
    }
    BuiltinOutcome {
        stdout: report.stdout,
        stderr: report.stderr,
        exit_code: if report.declined { 1 } else { code },
    }
}

#[cfg(all(
    test,
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[test]
fn ordinary_copies_on_real_files_keep_existing_inode_and_link_semantics() {
    use crate::vfs::real::RealFuse;
    use std::os::unix::fs::{MetadataExt, symlink};
    struct Tree(std::path::PathBuf);
    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let tree = Tree(
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../out")
            .join(format!("cp-real-test-{}", std::process::id())),
    );
    std::fs::create_dir_all(tree.0.join("src/dir")).unwrap();
    std::fs::write(tree.0.join("src/file"), b"new").unwrap();
    std::fs::write(tree.0.join("src/dir/child"), b"child").unwrap();
    symlink("file", tree.0.join("src/sym")).unwrap();
    std::fs::write(tree.0.join("destination"), b"longer old content").unwrap();
    std::fs::hard_link(tree.0.join("destination"), tree.0.join("peer")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    assert!(
        !fs.getattr(fs.root(), None, &Default::default())
            .unwrap()
            .atomic_publication
    );
    let run = |operands: &[&str]| {
        try_run_fs_command(
            "cp",
            &operands.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            "",
            "/",
            &Default::default(),
            &fs,
        )
        .unwrap()
    };
    for operands in [
        &["/src/file", "/new"][..],
        &["/src/file", "/destination"],
        &["-R", "/src/dir", "/directory"],
        &["-P", "/src/sym", "/sym"],
        &["-l", "/src/file", "/hard"],
    ] {
        let r = run(operands);
        assert_eq!(r.exit_code, 0, "{operands:?}: {}", r.stderr);
    }
    assert_eq!(std::fs::read(tree.0.join("new")).unwrap(), b"new");
    assert_eq!(std::fs::read(tree.0.join("peer")).unwrap(), b"new");
    assert_eq!(
        std::fs::read(tree.0.join("directory/child")).unwrap(),
        b"child"
    );
    assert_eq!(
        std::fs::read_link(tree.0.join("sym")).unwrap(),
        std::path::Path::new("file")
    );
    assert_eq!(
        std::fs::metadata(tree.0.join("src/file")).unwrap().ino(),
        std::fs::metadata(tree.0.join("hard")).unwrap().ino()
    );
    std::fs::write(tree.0.join("destination"), b"retained").unwrap();
    assert_ne!(run(&["-b", "/src/file", "/destination"]).exit_code, 0);
    assert_eq!(
        std::fs::read(tree.0.join("destination")).unwrap(),
        b"retained"
    );
    assert!(!tree.0.join("destination~").exists());
}
