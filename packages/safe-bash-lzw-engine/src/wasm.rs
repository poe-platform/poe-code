use crate::Encoder;

static mut INPUT: [u8; 65536] = [0; 65536];

pub struct Session {
    encoder: Option<Encoder>,
    output: Vec<u8>,
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_input() -> *mut u8 {
    (&raw mut INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_create() -> *mut Session {
    Box::into_raw(Box::new(Session {
        encoder: Some(Encoder::default()),
        output: Vec::new(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_push(
    session: *mut Session,
    length: usize,
    final_chunk: bool,
) -> usize {
    assert!(length <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    session.output.clear();
    session
        .encoder
        .as_mut()
        .unwrap()
        .push(input, &mut session.output);
    if final_chunk {
        session.encoder.take().unwrap().finish(&mut session.output);
    }
    session.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_output(session: *const Session) -> *const u8 {
    unsafe { (*session).output.as_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_destroy(session: *mut Session) {
    drop(unsafe { Box::from_raw(session) });
}
