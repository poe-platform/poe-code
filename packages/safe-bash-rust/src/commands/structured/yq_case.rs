// Go/yq applies simple Unicode mappings independently to each code point.
pub(super) fn convert(text: &str, uppercase: bool) -> String {
    text.chars()
        .map(|character| safe_bash_byte_codec_engine::case::map(character, uppercase, true))
        .collect()
}
