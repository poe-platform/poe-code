use std::{cell::RefCell, slice};
thread_local! { static VIEW:RefCell<crate::engine::View>=RefCell::new(crate::engine::View::default()); }

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    pub fn check() -> u32;
    pub fn diagnostic(level: u32, pointer: *const u8, length: usize) -> u32;
}

pub struct Response {
    bytes: Vec<u8>,
    status: u32,
    sync: Option<Vec<u8>>,
}

#[unsafe(no_mangle)]
pub extern "C" fn vega_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()) as *mut u8
}
#[unsafe(no_mangle)]
pub extern "C" fn vega_input_accepted() -> u32 {
    VIEW.with(|view| u32::from(view.borrow().input_accepted))
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_free(pointer: *mut u8, length: usize) {
    unsafe {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer, length,
        )));
    }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_render(pointer: *const u8, length: usize) -> *mut Response {
    let source = unsafe { slice::from_raw_parts(pointer, length) };
    let (result, sync) = VIEW.with(|view| {
        let mut view = view.borrow_mut();
        let result = view.render_request(source);
        (result, view.failure_sync.take())
    });
    let result = match result {
        Ok(bytes) => Response {
            bytes,
            status: 0,
            sync: None,
        },
        Err(error) => {
            if let Some(url) = error.strip_prefix("\0load:").or_else(|| {
                (error.starts_with("\0data:") || error.starts_with("\0image:"))
                    .then_some(error.as_str())
            }) {
                match VIEW.with(|view| view.borrow_mut().resource_update(url)) {
                    Ok(bytes) => Response {
                        bytes,
                        status: 2,
                        sync: None,
                    },
                    Err(error) => Response {
                        bytes: error.into_bytes(),
                        status: 1,
                        sync: None,
                    },
                }
            } else {
                Response {
                    bytes: error.into_bytes(),
                    status: 1,
                    sync,
                }
            }
        }
    };
    Box::into_raw(Box::new(result))
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_data(pointer: *const Response) -> *const u8 {
    unsafe { (*pointer).bytes.as_ptr() }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_length(pointer: *const Response) -> usize {
    unsafe { (*pointer).bytes.len() }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_status(pointer: *const Response) -> u32 {
    unsafe { (*pointer).status }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_sync_data(pointer: *const Response) -> *const u8 {
    unsafe {
        (*pointer)
            .sync
            .as_ref()
            .map_or(std::ptr::null(), |bytes| bytes.as_ptr())
    }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_sync_length(pointer: *const Response) -> usize {
    unsafe { (*pointer).sync.as_ref().map_or(0, Vec::len) }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vega_response_free(pointer: *mut Response) {
    unsafe {
        drop(Box::from_raw(pointer));
    }
}
