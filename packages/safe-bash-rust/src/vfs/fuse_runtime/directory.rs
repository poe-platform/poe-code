use super::io::combine_cleanup;
use super::*;
use crate::CancellationToken;

#[derive(Default)]
pub struct FuseReadDirectoryOptions<'a> {
    pub resolution: ResolveFusePathOptions<'a>,
    pub max_entries: Option<usize>,
    /// Total raw name bytes, independent of UTF-8 validity.
    pub max_bytes: Option<usize>,
}

/// One retained directory handle and lookup walk. Pages are requested only when
/// consumed; dropping or explicitly closing the iterator retires both owners.
pub struct FuseDirectoryStream<'a> {
    fs: &'a dyn FuseFileSystem,
    path: ResolvedFusePath<'a>,
    dh: FuseDirectoryHandle,
    cancel: Option<CancellationToken>,
    check: Option<&'a dyn Fn() -> Result<(), String>>,
    removal: Option<std::sync::Arc<FuseRemovalContext>>,
    page: std::vec::IntoIter<FuseDirectoryEntry>,
    eof: bool,
    offset: u64,
    count: usize,
    bytes: usize,
    max_entries: Option<usize>,
    max_bytes: Option<usize>,
    // Brent's cycle detector uses constant memory for opaque provider cookies.
    anchor: u64,
    distance: u128,
    power: u128,
    completion: Option<Result<(), String>>,
}

impl FuseDirectoryStream<'_> {
    pub fn close(&mut self) -> Result<(), String> {
        if let Some(result) = &self.completion {
            return result.clone();
        }
        let result = self.fs.releasedir(self.path.entry.ino, self.dh);
        let result = combine_cleanup(result, self.path.forget());
        self.page = Vec::new().into_iter();
        self.completion = Some(result.clone());
        result
    }
}
impl Drop for FuseDirectoryStream<'_> {
    fn drop(&mut self) {
        if self.completion.is_none() {
            let _ = self.close();
        }
    }
}
impl Iterator for FuseDirectoryStream<'_> {
    type Item = Result<FuseDirectoryEntry, String>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.completion.is_some() {
            return None;
        }
        let next = (|| {
            if self.page.len() == 0 && self.eof {
                return Ok(None);
            }
            let controls = FuseOptions {
                cancel: self.cancel.as_ref(),
                check: self.check,
                removal: self.removal.clone(),
            };
            controls.check()?;
            if self.page.len() == 0 {
                let maximum = self.max_entries.map_or(128, |limit| {
                    limit.saturating_sub(self.count).saturating_add(1).min(128)
                });
                let page = self.fs.readdir(
                    self.path.entry.ino,
                    self.dh,
                    self.offset,
                    maximum,
                    &controls,
                )?;
                controls.check()?;
                if page.entries.len() > maximum || page.entries.is_empty() && !page.eof {
                    return Err("EIO: invalid directory page".into());
                }
                self.page = page.entries.into_iter();
                self.eof = page.eof;
            }
            let Some(entry) = self.page.next() else {
                return Ok(None);
            };
            let name = &entry.name;
            if name.is_empty()
                || name == b"."
                || name == b".."
                || name.contains(&0)
                || name.contains(&b'/')
                || entry.cookie == 0
                || entry.cookie == self.offset
            {
                return Err("EIO: invalid directory entry".into());
            }
            if self.max_entries.is_some_and(|limit| self.count == limit)
                || self
                    .max_bytes
                    .is_some_and(|limit| name.len() > limit.saturating_sub(self.bytes))
            {
                return Err("EFBIG: directory limit exceeded".into());
            }
            if entry.cookie == self.anchor {
                return Err("EIO: directory cookie cycle".into());
            }
            self.distance += 1;
            if self.distance == self.power {
                self.anchor = entry.cookie;
                self.distance = 0;
                if self.power < 1u128 << 64 {
                    self.power *= 2;
                }
            }
            self.count = self
                .count
                .checked_add(1)
                .ok_or("EFBIG: directory entry count overflow")?;
            self.bytes = self
                .bytes
                .checked_add(name.len())
                .ok_or("EFBIG: directory byte count overflow")?;
            self.offset = entry.cookie;
            Ok(Some(entry))
        })();
        match next {
            Ok(Some(entry)) => Some(Ok(entry)),
            Ok(None) => self.close().err().map(Err),
            Err(error) => Some(combine_cleanup(Err(error), self.close())),
        }
    }
}

pub fn iterate_fuse_directory<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &FuseReadDirectoryOptions<'a>,
) -> Result<FuseDirectoryStream<'a>, String> {
    let mut path = resolve_fuse_path(fs, path, &options.resolution)?;
    let controls = &options.resolution.operation;
    let opening = controls
        .check()
        .and_then(|()| fs.opendir(path.entry.ino, controls));
    let dh = match opening {
        Ok(dh) => dh,
        Err(error) => return combine_cleanup(Err(error), path.forget()),
    };
    let mut stream = FuseDirectoryStream {
        fs,
        path,
        dh,
        cancel: controls.cancel.cloned(),
        check: controls.check,
        removal: controls.removal.clone(),
        page: Vec::new().into_iter(),
        eof: false,
        offset: 0,
        count: 0,
        bytes: 0,
        max_entries: options.max_entries,
        max_bytes: options.max_bytes,
        anchor: 0,
        distance: 0,
        power: 1,
        completion: None,
    };
    if let Err(error) = controls.check() {
        return combine_cleanup(Err(error), stream.close());
    }
    Ok(stream)
}

pub fn read_fuse_directory(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    options: &FuseReadDirectoryOptions<'_>,
) -> Result<Vec<FuseDirectoryEntry>, String> {
    let mut result = Vec::new();
    for entry in iterate_fuse_directory(fs, path, options)? {
        let entry = entry?;
        result
            .try_reserve(1)
            .map_err(|_| "ENOSPC: insufficient memory for directory collection")?;
        result.push(entry);
    }
    Ok(result)
}
