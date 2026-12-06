use safe_bash_byte_codec_engine::quote::{self, Style};

pub(in crate::commands) fn filename(text: &str, unicode: bool) -> String {
    crate::vfs::bytes_to_stream_string(
        quote::quote(
            &crate::vfs::stream_string_to_bytes(text),
            Style::Filename,
            unicode,
        )
        .as_bytes(),
    )
}

pub(in crate::commands) fn quote(text: &str, shell: bool, unicode: bool) -> String {
    crate::vfs::bytes_to_stream_string(
        quote::quote(
            &crate::vfs::stream_string_to_bytes(text),
            if shell {
                Style::Shell
            } else {
                Style::Diagnostic
            },
            unicode,
        )
        .as_bytes(),
    )
}
