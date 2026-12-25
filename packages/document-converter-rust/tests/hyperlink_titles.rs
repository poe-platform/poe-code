use document_converter_rust::{Format, convert};

#[test]
fn pandoc_hyperlink_titles_reach_docx_without_changing_labels_or_destinations() {
    for target in ["https://example.test/path", "#bookmark"] {
        for (title, tooltip) in [
            ("", ""),
            ("Title", " w:tooltip=\"Title\""),
            (
                r#"café 東京 & \"quoted\" <tip>"#,
                " w:tooltip=\"café 東京 &amp; &quot;quoted&quot; &lt;tip&gt;\"",
            ),
        ] {
            let json = format!(
                r#"{{"mode":"pandoc","document":{{"metadata":{{}},"blocks":[{{"t":"Para","c":[{{"t":"Link","c":[["",[],[]],[{{"t":"Str","c":"label"}}],["{target}","{title}"]]}}]}},{{"t":"Header","c":[1,["bookmark",[],[]],[{{"t":"Str","c":"Target"}}]]}}]}}}}"#
            );
            let mut request = (json.len() as u32).to_le_bytes().to_vec();
            request.extend_from_slice(json.as_bytes());
            let output = convert(&request, Format::Docx).unwrap();
            assert!(output.diagnostics.is_empty());
            let xml = String::from_utf8_lossy(&output.bytes);
            let hyperlink = xml
                .split("<w:hyperlink ")
                .nth(1)
                .unwrap()
                .split("</w:hyperlink>")
                .next()
                .unwrap();
            if title.is_empty() {
                assert!(!hyperlink.contains("w:tooltip="));
            } else {
                assert!(hyperlink.contains(tooltip), "{target}: {hyperlink}");
            }
            assert!(hyperlink.contains(">label</w:t>"));
            if target.starts_with('#') {
                assert!(hyperlink.starts_with("w:anchor=\"bookmark\""));
                assert!(xml.contains("w:name=\"bookmark\""));
            } else {
                let relationship = hyperlink
                    .strip_prefix("r:id=\"")
                    .unwrap()
                    .split('"')
                    .next()
                    .unwrap();
                assert!(xml.contains(&format!("Id=\"{relationship}\"")));
                assert!(xml.contains(&format!("Target=\"{target}\" TargetMode=\"External\"")));
            }
        }
    }
}
