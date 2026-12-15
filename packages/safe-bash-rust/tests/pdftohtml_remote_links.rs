use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn remote_links_match_poppler_in_every_output_mode() {
    let input = include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/html-remote-links.pdf");
    let cases = include_str!("../../safe-bash-command-pdftotext/src/fixtures/html-remote-links.tsv");
    for mode in ["flowing", "positioned", "xml"] {
        let mut outputs = Vec::new();
        for convert in [false, true] {
            let fs = MemoryVfs::default();
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/links.pdf", input, &Default::default())).unwrap();
            let mut args = vec!["-i", "-zoom", "1", "-noframes"];
            if mode == "xml" { args.push("-xml"); }
            if mode == "positioned" { args.push("-s"); }
            if convert { args.push("-p"); }
            args.extend(["/links.pdf", "/out"]);
            let result = try_run_archive_command("pdftohtml", &args.into_iter().map(String::from).collect::<Vec<_>>(), "", "/", &Default::default(), &fs.fuse(), &ExecutionBudget::default()).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/links.pdf", &Default::default())).unwrap(), input);
            let path = if mode == "xml" { b"/out.xml".as_slice() } else { b"/out.html" };
            let mut output = String::from_utf8(run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()).unwrap();
            for row in cases.lines() {
                let fields: Vec<_> = row.split('\t').collect();
                let label = fields[0];
                let href = fields[if convert { 2 } else { 1 }].replace('&', "&amp;").replace('"', "&quot;");
                assert!(output.contains(label), "{mode}: {label}: {output}");
                if href.is_empty() {
                    assert!(!output.contains(&format!("\">{label}</a>")), "{label}: {output}");
                } else {
                    let link = format!("<a href=\"{href}\">{label}</a>");
                    assert!(output.contains(&link), "{mode}, convert={convert}: {label}: {output}");
                    output = output.replace(&link, label);
                }
            }
            outputs.push(output);
        }
        assert_eq!(outputs[0], outputs[1], "Conversion must only change link targets");
    }
}
