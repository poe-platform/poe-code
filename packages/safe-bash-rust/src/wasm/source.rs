#[cfg(target_arch = "wasm32")]
use super::host_fs::Reply;
use crate::vfs::fuse::FuseByteSource;
use crate::vfs::fuse_wire::wire::Input;
use std::task::{Context, Poll};
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "safe_bash_host")]
unsafe extern "C" {
    fn fuse_source(id: u32, action: u32, reply: *mut Reply) -> i32;
}

pub(super) struct GuestSource(pub u32);
impl GuestSource {
    fn call(&self, action: u32) -> Result<Vec<u8>, String> {
        #[cfg(target_arch = "wasm32")]
        {
            let mut reply = Reply::empty();
            let status = unsafe { fuse_source(self.0, action, &mut reply) };
            unsafe { reply.take(status) }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = (self.0, action);
            Err("ENOTSUP: JS source import requires WebAssembly".into())
        }
    }
}
impl FuseByteSource for GuestSource {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        let result = self.call(0).and_then(|bytes| {
            let mut r = Input(&bytes);
            let chunk = r.optional(|r| Ok(r.bytes()?.to_vec()))?;
            r.end()?;
            Ok(chunk)
        });
        Poll::Ready(result.transpose())
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(self.call(1).and_then(|v| Input(&v).end()))
    }
}
