use safe_bash_rust::Shell;

#[test]
fn sqlite_html_escapes_headers_text_blobs_and_null_replacements() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(r#"sqlite3 :memory: <<'SQL'
.headers on
.mode html
SELECT char(97,39,122,38,60,62,34) AS "h'&<>", x'61277a263c3e22' AS blob, char(97,39,122,0,38) AS nul;
.headers off
.nullvalue "n'&<>"
SELECT NULL;
SQL"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        concat!(
            "<TR><TH>h&#39;&amp;&lt;&gt;</TH>\n<TH>blob</TH>\n<TH>nul</TH>\n</TR>\n",
            "<TR><TD>a&#39;z&amp;&lt;&gt;&quot;</TD>\n<TD>a&#39;z&amp;&lt;&gt;&quot;</TD>\n<TD>a&#39;z</TD>\n</TR>\n",
            "<TR><TD>n&#39;&amp;&lt;&gt;</TD>\n</TR>\n"
        )
    );
    assert!(!result.used_typescript_bridge);
}
