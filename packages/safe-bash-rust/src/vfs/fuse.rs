//! Inode operations shared by filesystem providers and the shell runtime.
//!
//! Names are single byte components. Lookups and open handles own independent
//! references; an inode's former pathname never grants authority to a replacement.
mod revision;

use super::{EntryIdentity, FileStat, VfsEntryKind};
use crate::CancellationToken;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

static NEXT_SCOPE: AtomicU64 = AtomicU64::new(1);

/// Allocate a process-local qualification domain for one filesystem session.
pub fn next_fuse_scope() -> u64 {
    NEXT_SCOPE.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FuseInode {
    pub scope: u64,
    pub id: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FuseFileHandle {
    pub scope: u64,
    pub id: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FuseDirectoryHandle {
    pub scope: u64,
    pub id: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseAccess {
    Read,
    Write,
    ReadWrite,
}

impl FuseAccess {
    pub(crate) fn readable(self) -> bool {
        self != Self::Write
    }
    pub(crate) fn writable(self) -> bool {
        self != Self::Read
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseSpecialType {
    Character,
    Block,
    Fifo,
    Socket,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseWriteOperation {
    Write,
    Append,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseSynchronization {
    Data,
    All,
}

#[derive(Clone, Default)]
pub struct FuseAccessOptions<'a> {
    pub operation: FuseOptions<'a>,
    /// Admission for this inode or prospective children of a directory. This
    /// checks support before copying/publishing; it does not synchronize data.
    pub synchronization: Option<FuseSynchronization>,
    /// Require this payload operation on the inode or prospective children.
    /// Providers refuse unsupported operations without acquiring output handles
    /// or changing data; overlays use this before creating copy-up ancestors.
    pub write_operation: Option<FuseWriteOperation>,
    /// Check known append growth against enforced quotas before acquiring or
    /// copying data. On a directory this is the size of a prospective child.
    /// Subsequent mutations still check the live quota.
    pub append_bytes: Option<u64>,
}

#[derive(Clone, Copy, Debug)]
pub struct FuseOpenOptions {
    /// Require synchronization support before acquiring a handle.
    pub synchronization: Option<FuseSynchronization>,
    /// Require this payload operation before acquiring the handle.
    pub write_operation: Option<FuseWriteOperation>,
    pub access: FuseAccess,
    pub special: Option<FuseSpecialType>,
}

/// One removal invocation, including ancestor traversal and cleanup. Providers
/// can key aggregate accounting by this Arc and retain only a Weak reference.
/// The runtime retires it after all synchronous operation/cleanup work settles.
pub struct FuseRemovalContext {
    pub(crate) active: AtomicBool,
}
impl FuseRemovalContext {
    pub fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
}

#[derive(Clone, Default)]
pub struct FuseOptions<'a> {
    pub cancel: Option<&'a CancellationToken>,
    /// Recheck caller admission at operation, wait, and publication boundaries.
    pub check: Option<&'a dyn Fn() -> Result<(), String>>,
    pub removal: Option<std::sync::Arc<FuseRemovalContext>>,
}

impl FuseOptions<'_> {
    pub fn check(&self) -> Result<(), String> {
        if self.cancel.is_some_and(CancellationToken::is_cancelled) {
            Err("ECANCELED: filesystem operation cancelled".into())
        } else if let Some(check) = self.check {
            check()
        } else {
            Ok(())
        }
    }
}

/// Guard metadata for the selected retained handle image, or the live inode
/// when no handle is supplied. Unsupported exact checks reject ENOTSUP.
#[derive(Clone, Default)]
pub struct FuseGetattrOptions<'a> {
    pub operation: FuseOptions<'a>,
    pub expected: Option<FuseRevision>,
}

/// A backend-qualified comparison receipt, never inode or pathname authority.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuseRevision {
    pub(crate) scope: u64,
    pub(super) identity: EntryIdentity,
    pub(super) version: u64,
    pub(super) backing: Option<std::sync::Arc<FuseRevision>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FuseStat {
    pub metadata: FileStat,
    pub atime_ns: Option<i128>,
    pub mtime_ns: Option<i128>,
    pub ctime_ns: Option<i128>,
    pub birthtime_ns: Option<i128>,
    pub rdev_major: Option<u64>,
    pub rdev_minor: Option<u64>,
    pub revision: Option<FuseRevision>,
    /// The directory exists through descendants; mkdir may persist it.
    pub implicit_directory: bool,
    /// The provider supports bounded ordinary recursive removal at this inode.
    pub recursive_removal: bool,
    /// Directory children support atomic revision and namespace guards.
    pub conditional_removal: bool,
    /// Removal of a child directory can test only snapshot emptiness.
    pub snapshot_rmdir: bool,
    pub tree_removal: bool,
    pub tree_cleanup: bool,
    pub anonymous_files: bool,
    pub atomic_publication: bool,
    pub preserve_identity_publication: bool,
    /// The backing resource enforces the reported permission bits.
    pub permissions: bool,
}

pub(crate) fn milliseconds_to_nanoseconds(milliseconds: f64) -> Option<i128> {
    if !milliseconds.is_finite() {
        return None;
    }
    (milliseconds.trunc() as i128)
        .checked_mul(1_000_000)
        .and_then(|whole| {
            whole.checked_add((milliseconds.fract() * 1_000_000.0 + 0.5).floor() as i128)
        })
}

impl FuseStat {
    /// Providers supply their own qualification domain. Display metadata alone
    /// never substitutes for this receipt when checking a conditional mutation.
    pub fn new(scope: u64, metadata: FileStat) -> Self {
        let revision =
            metadata
                .identity
                .clone()
                .zip(metadata.revision)
                .map(|(identity, version)| FuseRevision {
                    scope,
                    identity,
                    version,
                    backing: None,
                });
        Self {
            atime_ns: milliseconds_to_nanoseconds(metadata.atime_ms),
            mtime_ns: milliseconds_to_nanoseconds(metadata.mtime_ms),
            ctime_ns: metadata.ctime_ms.and_then(milliseconds_to_nanoseconds),
            birthtime_ns: metadata.birthtime_ms.and_then(milliseconds_to_nanoseconds),
            metadata,
            rdev_major: None,
            rdev_minor: None,
            revision,
            implicit_directory: false,
            recursive_removal: false,
            conditional_removal: false,
            snapshot_rmdir: false,
            tree_removal: false,
            tree_cleanup: false,
            anonymous_files: false,
            atomic_publication: false,
            preserve_identity_publication: false,
            permissions: false,
        }
    }
}

impl FuseRevision {
    pub(crate) fn matches(&self, scope: u64, stat: &FileStat) -> bool {
        self.scope == scope
            && self.backing.is_none()
            && stat.identity.as_ref() == Some(&self.identity)
            && stat.revision == Some(self.version)
    }
}

#[derive(Clone, Debug, Default)]
pub enum FuseExpected {
    #[default]
    Any,
    Absent,
    Revision(FuseRevision),
}

#[derive(Clone, Debug)]
pub struct FuseEntryBinding {
    pub parent: FuseInode,
    pub name: Vec<u8>,
    /// None requires absence.
    pub expected: Option<FuseRevision>,
}

/// Internal cross-storage comparison retained by a provider until commit.
/// Observations are opaque and never confer inode or pathname authority.
/// Drop them promptly after the guarded operation. Source destruction revokes
/// their checks, but retained pins and storage stay charged until all clones drop.
#[derive(Clone)]
pub struct FuseAtomicObservation {
    pub(crate) memory: crate::vfs::memory::MemoryObservation,
    pub(crate) cancellation: CancellationToken,
}

pub enum FuseAtomicCondition<'a> {
    Entry(&'a FuseEntryBinding),
    Ancestor(&'a FuseAncestorBinding),
    Revision { ino: FuseInode, expected: &'a FuseRevision },
}

#[derive(Default)]
pub struct FuseMutationOptions<'a> {
    pub operation: FuseOptions<'a>,
    pub entries: &'a [FuseEntryBinding],
    pub ancestors: &'a [FuseAncestorBinding],
    /// All observations must be checked under the same storage locks as commit.
    /// Providers without that capability reject them before effects.
    pub observations: &'a [FuseAtomicObservation],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseCreateFlag {
    Write,
    WriteExclusive,
    Append,
    AppendExclusive,
}

pub struct FuseCreateOptions<'a> {
    /// Require synchronization support before creating or truncating.
    pub synchronization: Option<FuseSynchronization>,
    /// Refuse unsupported payload operations before creating or truncating.
    pub write_operation: Option<FuseWriteOperation>,
    pub mutation: FuseMutationOptions<'a>,
    pub expected: FuseExpected,
    pub flag: FuseCreateFlag,
    pub access: FuseAccess,
    pub mode: Option<u32>,
    /// Own the acquired entry even when it already existed. Removal or explicit
    /// destruction deletes it; use an exclusive flag or inspect creation when
    /// ownership should apply only to newly created files.
    pub own_cleanup: bool,
}

impl Default for FuseCreateOptions<'_> {
    fn default() -> Self {
        Self {
            synchronization: None,
            write_operation: None,
            mutation: FuseMutationOptions::default(),
            expected: FuseExpected::Any,
            flag: FuseCreateFlag::Write,
            access: FuseAccess::Write,
            mode: None,
            own_cleanup: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseCreation {
    Created,
    Opened,
    Truncated,
}

#[derive(Clone, Debug)]
pub struct FuseCreatedEntry {
    pub entry: FuseEntry,
    pub fh: FuseFileHandle,
    pub creation: FuseCreation,
    pub cleanup: Option<std::sync::Arc<dyn FuseTreeCleanup>>,
}

#[derive(Clone, Debug)]
pub struct FuseDirectoryCreation {
    pub entry: FuseEntry,
    pub cleanup: Option<std::sync::Arc<dyn FuseTreeCleanup>>,
    pub mode_restore: Option<std::sync::Arc<dyn FuseModeRestore>>,
}

#[derive(Default)]
pub struct FuseMkdirOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    pub expected: FuseExpected,
    pub materialize: bool,
    pub own_cleanup: bool,
    pub restore_mode: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FuseAttributes {
    pub size: Option<u64>,
    pub mode: Option<u32>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub atime_ns: Option<i128>,
    pub mtime_ns: Option<i128>,
}

#[derive(Default)]
pub struct FuseSetattrOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    pub expected: Option<FuseRevision>,
}

pub struct FusePublicationBackup<'a> {
    /// Move the replaced entry, preserving its inode; false creates a snapshot.
    pub rename: bool,
    pub mutation: FuseMutationOptions<'a>,
    pub parent: FuseInode,
    pub name: Vec<u8>,
    pub expected: Option<FuseRevision>,
}

#[derive(Default)]
pub struct FusePublicationOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    /// None requires absence; a receipt requires the same current revision.
    pub expected: Option<FuseRevision>,
    pub max_bytes: Option<u64>,
    pub mode: Option<u32>,
    pub atime_ns: Option<i128>,
    pub mtime_ns: Option<i128>,
    pub own_cleanup: bool,
    pub backup: Option<FusePublicationBackup<'a>>,
    pub remove: &'a [FuseEntryBinding],
    /// Applies only to regular-file publication.
    pub preserve_identity: bool,
    /// A materializing overlay reserves logical upper capacity during producer callbacks.
    /// Ordinary publications check logical capacity at commit. Host forwarding is unsupported.
    pub reserve_copy_up_capacity: bool,
}

/// One guarded regular-file replacement in an atomic batch publication.
pub struct FuseBatchFile<'a> {
    pub parent: FuseInode,
    pub name: Vec<u8>,
    pub source: Box<dyn FuseByteSource + 'a>,
    /// None requires the name to remain absent.
    pub expected: Option<FuseRevision>,
    pub mode: Option<u32>,
    pub max_bytes: Option<u64>,
    pub atime_ns: Option<i128>,
    pub mtime_ns: Option<i128>,
}

/// Publication polls one chunk at a time. A poll may suspend for host I/O, but
/// must return Pending with a registered waker to wait on an in-process event.
/// The first poll acquires the producer, after argument validation. Close
/// retires it once, including after a read failure or cancellation, and must
/// tolerate cancellation before the first acquisition. Drop must
/// release resources synchronously when the owning publication future is dropped
/// or cancellation interrupts a pending close. Sources may borrow the runtime's thread-local command streams.
pub trait FuseByteSource {
    fn poll_next(
        &mut self,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Vec<u8>, String>>>;
    fn poll_close(
        &mut self,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), String>>;
}

pub type FuseFuture<'a, T> =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, String>> + 'a>>;

#[derive(Clone, Debug)]
pub struct FusePublishedEntry {
    pub entry: FuseEntry,
    pub cleanup: Option<std::sync::Arc<dyn FuseTreeCleanup>>,
}

#[derive(Default)]
pub struct FuseRenameOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    pub no_replace: bool,
}

#[derive(Default)]
pub struct FuseLinkOptions<'a> {
    pub backup: Option<FusePublicationBackup<'a>>,
    pub mutation: FuseMutationOptions<'a>,
    pub expected: FuseExpected,
}

#[derive(Default)]
pub struct FuseRemoveOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    pub expected: Option<FuseRevision>,
    pub return_receipt: bool,
}

#[derive(Default)]
pub struct FuseCleanupOptions<'a> {
    pub operation: FuseOptions<'a>,
    /// Conditions checked atomically with removal of the owned binding.
    pub observations: &'a [FuseAtomicObservation],
}

/// One-shot ownership of a previously acquired tree. Close keeps its data;
/// remove checks the retained binding. Repeated calls return settled results.
/// The lease is independent of borrowed views, including their destruction.
/// Destruction of the owning provider removes its active owned trees; close the
/// lease first to preserve data. Dropping the caller's Arc does not settle a
/// registered lease: bytes stay charged until close, remove or owner destruction.
/// Observation conflicts settle the lease without removing the owned tree.
/// Concurrent calls share that settlement. Dropping a pending future keeps
/// the lease active for another call or destruction to resume. Providers keep
/// required authority across suspension and subscribe to cancellation wakeups.
pub trait FuseTreeCleanup: std::fmt::Debug + Send + Sync {
    fn remove<'a>(&'a self, options: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()>;
    fn close(&self) -> FuseFuture<'_, ()>;
}

/// One-shot restoration of the acquired directory's mode. Restoration ignores
/// the creation signal, revalidates retained ancestors and refuses foreign mode
/// changes. Destruction restores outstanding leases before retiring inode authority.
/// A restoration lease can outlive a dropped borrowed filesystem view. Concurrent
/// calls await one restoration. Dropping a pending future retains the lease for
/// a later call or destruction to resume; no filesystem lock spans suspension.
pub trait FuseModeRestore: std::fmt::Debug + Send + Sync {
    fn restore(&self) -> FuseFuture<'_, ()>;
}

pub struct FuseTreeRemoveOptions<'a> {
    pub mutation: FuseMutationOptions<'a>,
    pub expected: FuseRevision,
}

/// Listing metadata for an explicitly trashed entry. Only `item` selects the
/// provider's retained restore authority; displayed paths grant no authority.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuseTrashItem {
    pub item: String,
    pub path: String,
    pub deletion_date: String,
}

#[derive(Clone, Debug)]
pub struct FuseRemovalReceipt {
    pub entry: FuseStat,
    pub parent: FuseStat,
}

/// A secondary, read-only namespace proof for a followed symlink. Both byte
/// paths are relative to the retained walk root. Only the original walk owns
/// the returned destination and may use it for a subsequent operation.
#[derive(Clone, Debug)]
pub struct FuseFollowConfirmation {
    pub root: FuseInode,
    pub link: FuseAncestorBinding,
    pub operand: Vec<u8>,
    pub canonical: Vec<u8>,
    pub confined: bool,
    pub follow_final: bool,
    pub allow_missing: bool,
    /// Physical prefix removed from absolute link contents by a rooted view.
    pub absolute_prefix: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FuseEntry {
    pub ino: FuseInode,
    pub stat: FuseStat,
    /// Borrowed symlink domain root, qualified by this filesystem view. Every
    /// entry in that domain carries the same token; no lookup is acquired.
    pub boundary: Option<FuseInode>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FusePublicationMode {
    /// Reads pin an immutable version. Writes remain private until conditional
    /// publication on flush or release; append selects the private EOF.
    Conditional,
    /// Reads pin a version and writes remain private until flush or release,
    /// without an atomic comparison guarantee. Truncation stays private too;
    /// release with discard retires all unpublished changes.
    Staged,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FuseFileInfo {
    /// None means the publication behavior is unspecified.
    pub publication: Option<FusePublicationMode>,
    pub seekable: bool,
    pub append_position: bool,
    /// Collection to EOF is allowed for a whole-object handle even if it is
    /// sequential. This never overrides an explicit caller byte bound.
    pub whole_file: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FuseReleaseOptions {
    /// Retire the handle without publishing private, uncommitted changes.
    /// This never rolls back writes that were already committed.
    pub discard: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuseReadiness {
    Ready,
    Blocked,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FuseAppendResult {
    pub count: usize,
    /// Captured by the append operation; never reconstructed from a later stat.
    pub position: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuseDirectoryEntry {
    pub name: Vec<u8>,
    pub kind: VfsEntryKind,
    pub cookie: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuseDirectoryPage {
    pub entries: Vec<FuseDirectoryEntry>,
    pub eof: bool,
}

pub(crate) fn validate_name(name: &[u8]) -> Result<(), String> {
    if name.is_empty() || name == b"." || name == b".." || name.contains(&0) || name.contains(&b'/')
    {
        Err("EINVAL: expected one filesystem name component".into())
    } else if name.len() > 255 {
        Err("ENAMETOOLONG: name exceeds 255 bytes".into())
    } else {
        Ok(())
    }
}

pub(crate) fn validate_offset(offset: u64) -> Result<(), String> {
    if offset > i64::MAX as u64 {
        Err("EINVAL: offset exceeds signed off_t".into())
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
pub struct FusePathLimits {
    pub max_path_bytes: usize,
    pub max_path_components: usize,
    pub max_symlinks: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuseAncestorBinding {
    pub parent: FuseInode,
    pub name: Vec<u8>,
    pub ino: FuseInode,
}

/// Private storage identity returned by trusted built-in providers. Metadata is
/// not a proof: external providers can implement same_inode without producing
/// this token, and comparisons across unknown storage domains stay unknown.
#[doc(hidden)]
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct FuseStorageIdentity(pub(super) StorageIdentity);

#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum StorageIdentity {
    Memory(EntryIdentity),
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    Native(u64, u64),
    Synthetic(FuseInode),
}

/// Compare retained authority across views. A custom provider's same_inode is
/// honored when both operands belong to that provider; otherwise only private
/// storage proofs establish identity or distinctness.
pub fn compare_fuse_inodes(
    left: &dyn FuseFileSystem,
    ino: FuseInode,
    right: &dyn FuseFileSystem,
    other: FuseInode,
    options: &FuseOptions<'_>,
) -> Result<Option<bool>, String> {
    options.check()?;
    if std::ptr::eq(left, right) {
        let result = left.same_inode(ino, other, options)?;
        options.check()?;
        return Ok(result);
    }
    let first = left.storage_identity(ino, options)?;
    options.check()?;
    let second = right.storage_identity(other, options)?;
    options.check()?;
    Ok(first.zip(second).map(|(a, b)| a == b))
}

/// Provider operations. Future-returning operations may wait for in-process
/// readiness. When given a cancellation token, a pending provider must subscribe
/// through `cancelled()` as well as its readiness source, then drain on cancel.
/// Synchronous operations may suspend for host I/O but cannot wait for in-process
/// events. Closing rejects new admissions before draining existing operations.
/// Cleanup transfers ownership once, including on failure.
/// Unsupported operations return ENOTSUP; consumers must not retry by pathname.
pub trait FuseFileSystem: Send + Sync {
    /// Compare live retained inodes, including aliases through different routes.
    /// None means the owning backend cannot prove identity or distinctness.
    fn same_inode(&self, ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String> {
        options.check()?;
        let first = self.storage_identity(ino, options)?;
        options.check()?;
        let second = self.storage_identity(other, options)?;
        options.check()?;
        Ok(if ino == other { Some(true) } else { first.zip(second).map(|(a, b)| a == b) })
    }
    #[doc(hidden)]
    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        self.getattr(ino, None, &FuseGetattrOptions { operation: options.clone(), expected: None })?;
        Ok(None)
    }
    fn root(&self) -> FuseInode;
    /// Whether observe can retain cross-storage atomic guards. Routing views
    /// must not infer this from their backing metadata or method defaults.
    fn supports_atomic_observations(&self) -> bool { false }
    fn observe(&self, _condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        Err("ENOTSUP: atomic storage observations unavailable".into())
    }
    fn path_limits(&self) -> Option<FusePathLimits> {
        None
    }
    /// Close admission and cancel pending work synchronously on this call.
    /// The returned future drains admitted operations and retires references.
    /// Dropping it never reopens admission; a later call resumes destruction.
    /// Drive or drop outstanding publication futures while awaiting destruction.
    /// Retire outstanding handles without publishing their private changes.
    fn destroy(&self) -> FuseFuture<'_, ()>;
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String>;
    /// Release lookup references only. Open file and directory handles retain
    /// their inode independently and remain valid until release/releasedir,
    /// including after the last lookup is forgotten or its name is removed.
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String>;
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String>;
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String>;
    /// Observe the current absolute byte spelling of a retained directory.
    /// This is display metadata, never authority. Detached/outside-view
    /// directories reject ENOENT; other inode kinds reject ENOTDIR.
    fn getpath(&self, _ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        options.check()?;
        Err("ENOTSUP: retained directory path observation unavailable".into())
    }
    /// Open a read-only content and size snapshot without copying the whole file.
    /// Unsupported providers reject before acquiring a handle or changing state.
    /// Ordinary open handles remain live; read, getattr and seek_end use this
    /// handle's captured contents until release.
    fn open_snapshot<'a>(
        &'a self,
        _ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            options.check()?;
            Err("ENOTSUP: snapshot opening unavailable".into())
        })
    }
    /// Open a read-only half-open range without consuming its prefix. Reads use
    /// absolute offsets and getattr describes the full file. This does not make
    /// ordinary handles seekable. Offsets outside the admitted range reject EINVAL;
    /// EOF is its end. Bounds fit the signed file-offset domain. Unsupported
    /// providers reject before acquisition.
    fn open_read_range<'a>(
        &'a self,
        _ino: FuseInode,
        _start: u64,
        _end_exclusive: Option<u64>,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            options.check()?;
            Err("ENOTSUP: ranged read opening unavailable".into())
        })
    }
    /// Namespace guards are checked atomically during acquisition. They are not
    /// retained by the handle; supply guards again for each write or append.
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle>;
    /// Suppress access-time updates on this retained handle before reading.
    /// Providers without this capability must reject without reading content.
    fn set_noatime(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        Err("ENOTSUP: preserving access time requires noatime support".into())
    }
    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String>;
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String>;
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String>;
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String>;
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String>;
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String>;
    fn check_entries(&self, _options: &FuseMutationOptions<'_>) -> Result<(), String> {
        Err("ENOTSUP: atomic guards unavailable".into())
    }
    fn create<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move { Err("ENOTSUP: file creation unavailable".into()) })
    }
    fn mkdir<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _mode: Option<u32>,
        _options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move { Err("ENOTSUP: directory creation unavailable".into()) })
    }
    fn unlink<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move { Err("ENOTSUP: file removal unavailable".into()) })
    }
    fn rmdir<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move { Err("ENOTSUP: directory removal unavailable".into()) })
    }
    fn prepare_tree_cleanup<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _ino: FuseInode,
        _options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, std::sync::Arc<dyn FuseTreeCleanup>> {
        Box::pin(async move { Err("ENOTSUP: tree cleanup unavailable".into()) })
    }
    fn check_tree_cleanup(
        &self,
        _cleanup: &std::sync::Arc<dyn FuseTreeCleanup>,
        _ino: FuseInode,
        _options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        Err("ENOTSUP: tree cleanup validation unavailable".into())
    }
    /// Ordinary non-atomic snapshot removal. Providers reserve configured
    /// aggregate budgets before effects and observe operation.removal liveness.
    fn remove_recursive<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move { Err("ENOTSUP: recursive removal unavailable".into()) })
    }
    /// Atomically remove the observed directory tree without invoking trash.
    fn remove_tree<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move { Err("ENOTSUP: atomic tree removal unavailable".into()) })
    }
    /// Explicit recoverable removal. Ordinary removal never invokes trash.
    fn trash_put<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async { Err("ENOTSUP: explicit trash unavailable".into()) })
    }
    /// A retained directory selects the provider; paths are display metadata.
    fn trash_list<'a>(
        &'a self,
        _directory: FuseInode,
        _options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        Box::pin(async { Err("ENOTSUP: trash listing unavailable".into()) })
    }
    fn trash_restore<'a>(
        &'a self,
        _directory: FuseInode,
        _item: &'a str,
        _options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async { Err("ENOTSUP: trash restoration unavailable".into()) })
    }
    fn symlink<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _target: &'a [u8],
        _options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move { Err("ENOTSUP: symlink creation unavailable".into()) })
    }
    /// Consume privately with backpressure, then compare and publish atomically.
    /// A successful EOF and successful source close must precede visible commit;
    /// a close error aborts publication. Source callbacks run without filesystem locks. Pending reads are cancelled
    /// by the invocation signal or destruction; destruction drains source cleanup.
    fn publish<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _source: Box<dyn FuseByteSource + 'a>,
        _options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async { Err("ENOTSUP: file publication unavailable".into()) })
    }
    /// Install all files under one commit. Unsupported routes and duplicate
    /// destinations reject before polling a source. Each returned entry owns
    /// one lookup, in the same order as the supplied files.
    fn publish_batch<'a>(
        &'a self,
        _files: Vec<FuseBatchFile<'a>>,
        _mutation: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(async { Err("ENOTSUP: atomic batch publication unavailable".into()) })
    }

    /// Declares whether symlink publication is available. Routing views may
    /// support only some destinations; publication still validates the route.
    fn supports_symlink_publication(&self) -> bool {
        false
    }

    /// Atomically replace the observed entry with a symlink without following it.
    fn publish_symlink<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _target: &'a [u8],
        _options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move { Err("ENOTSUP: symlink publication unavailable".into()) })
    }
    fn rename<'a>(
        &'a self,
        _parent: FuseInode,
        _name: &'a [u8],
        _destination: FuseInode,
        _new_name: &'a [u8],
        _options: &'a FuseRenameOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move { Err("ENOTSUP: rename unavailable".into()) })
    }
    /// Admit the routes for a prospective hard link without resolving either final name.
    /// The actual link still validates its source and destination at commit.
    fn check_link(
        &self,
        _source_parent: FuseInode,
        _source_name: &[u8],
        _target_parent: FuseInode,
        _target_name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        Err("ENOTSUP: hard link admission unavailable".into())
    }
    fn link<'a>(
        &'a self,
        _ino: FuseInode,
        _parent: FuseInode,
        _name: &'a [u8],
        _options: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move { Err("ENOTSUP: hardlinks unavailable".into()) })
    }
    fn create_anonymous<'a>(
        &'a self,
        _parent: FuseInode,
        _mode: u32,
        _options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move { Err("ENOTSUP: anonymous files unavailable".into()) })
    }
    fn setattr<'a>(
        &'a self,
        _ino: FuseInode,
        _changes: &'a FuseAttributes,
        _fh: Option<FuseFileHandle>,
        _options: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move { Err("ENOTSUP: metadata mutation unavailable".into()) })
    }
    /// Settle buffered publication. Handles declaring a publication mode must
    /// implement this; providers without buffered state need no work.
    fn flush(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        _options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        _options.check()
    }
    /// Declares whether the optional fsync operation is implemented. Runtime
    /// writes check this before creating, truncating or pulling producer data.
    /// A routing view may return true if any target supports it, but must honor
    /// the synchronization request in open/create before any effects on the selected core.
    fn supports_fsync(&self) -> bool {
        false
    }
    fn fsync(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        _data_only: bool,
        _options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        Err("ENOTSUP: synchronization unavailable".into())
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
    fn getxattr(
        &self,
        _ino: FuseInode,
        _name: &str,
        options: &FuseOptions<'_>,
    ) -> Result<Option<Vec<u8>>, String> {
        options.check()?;
        Err("ENOTSUP: extended attributes unavailable".into())
    }
    fn listxattr(&self, _ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        options.check()?;
        Err("ENOTSUP: extended attributes unavailable".into())
    }
    /// Virtual controls operate on an already-open file, including read-only mounts.
    fn ioctl(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        _operation: &str,
        _input: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        options.check()?;
        Err("ENOTSUP: file controls unavailable".into())
    }
    /// A single namespace already confirmed the traversal with its lookups.
    /// Views that merge or route namespaces must verify or forward the proof.
    fn confirm_follow(&self, _proof: &FuseFollowConfirmation, options: &FuseOptions<'_>) -> Result<(), String> {
        options.check()
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String>;
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        max_entries: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String>;
    /// Synchronize changes through the open directory handle, including after
    /// its name changes. Failure leaves the handle owned by the caller.
    fn fsyncdir(
        &self,
        _ino: FuseInode,
        _dh: FuseDirectoryHandle,
        _data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        Err("ENOTSUP: directory synchronization unavailable".into())
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
}
