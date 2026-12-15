use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16(value).unwrap()
}

#[test]
fn relative_rotation_skips_real_tokens_in_the_parent_chain() {
    let Value::Array(cases) = json::parse(include_bytes!("../../safe-bash-command-qpdf/src/fixtures/rotation-inheritance.json"), Default::default()).unwrap() else { panic!("expected cases") };
    let mut failures = Vec::new();
    for case in cases {
        let name = text(case.get("name").unwrap());
        let parent = text(case.get("parent").unwrap());
        let leaf = text(case.get("leaf").unwrap());
        let cycle = case.get("cycle") == Some(&Value::Bool(true));
        let ancestor = case.get("ancestor").map(text).unwrap_or_else(|| "null".into());
        let page_parent = case.get("pageParent").map(text).unwrap_or_else(|| "2 0 R".into());
        let bodies = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!("<< /Type /Pages /Count 1 /Kids [3 0 R] /Rotate {parent} /MediaBox [0 0 30 40] /Resources << >> {} >>", if cycle || case.get("ancestor").is_some() { "/Parent 7 0 R" } else { "" }),
            format!("<< /Type /Page /Parent {page_parent} /Contents 4 0 R /CropBox [1 2 28 37] {} >>", if leaf.is_empty() { String::new() } else { format!("/Rotate {leaf}") }),
            "<< /Length 4 >>\nstream\nq Q\n\nendstream".to_owned(), "90".to_owned(), "90.0".to_owned(), format!("<< /Parent 2 0 R /Rotate {ancestor} >>"),
        ];
        let mut pdf = "%PDF-1.7\n".to_owned();
        let mut offsets = vec![0];
        for (i, body) in bodies.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
        }
        let xref = pdf.len();
        pdf.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
        for offset in &offsets[1..] { pdf.push_str(&format!("{offset:010} 00000 n \n")); }
        pdf.push_str(&format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", offsets.len()));
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", pdf.as_bytes(), &Default::default())).unwrap();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
        let result = shell.exec(&format!("qpdf in.pdf --rotate={} out.pdf", text(case.get("delta").unwrap()))).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "", ""), "{name}");
        let report = shell.exec("qpdf out.pdf --json --json-key=qpdf --json-key=pages").unwrap();
        assert_eq!(report.exit_code, 0, "{}", report.stderr);
        let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
        let Value::Array(pages) = report.get("pages").unwrap() else { panic!("pages") };
        let Value::Array(objects) = report.get("qpdf").unwrap() else { panic!("qpdf") };
        let page = objects[1].get(&format!("obj:{}", text(pages[0].get("object").unwrap()))).unwrap().get("value").unwrap();
        if page.get("/Rotate") != case.get("expected") { failures.push(format!("{name}: {:?} != {:?}", page.get("/Rotate"), case.get("expected"))); }
        assert_eq!(page.get("/CropBox"), Some(&Value::Array(vec![Value::Number(1.), Value::Number(2.), Value::Number(28.), Value::Number(37.)])));
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), pdf.as_bytes());
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
