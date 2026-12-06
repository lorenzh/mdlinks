//! Port of `test/mdlinks.test.mjs`, test for test.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

use mdlinks::{
    check_folder, json_error, json_report, parse_args, parse_markdown, run, slugify, Args, Issue,
    USAGE,
};

const MISSING: &str = "/tmp/no-such";

/// A fresh temporary directory, removed on drop.
struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let name = format!("mdlinks-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let path = std::env::temp_dir().join(name);
        fs::create_dir_all(&path).unwrap();
        Root(path.canonicalize().unwrap())
    }

    fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }

    fn write(&self, rel: &str, contents: &str) {
        let full = self.0.join(rel);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, contents).unwrap();
    }

    fn mkdir(&self, rel: &str) {
        fs::create_dir_all(self.0.join(rel)).unwrap();
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn locate(text: &str, marker: &str) -> (usize, usize) {
    for (index, line) in text.split('\n').enumerate() {
        if let Some(column) = line.find(marker) {
            return (index + 1, column + 1);
        }
    }
    panic!("marker not found: {marker}");
}

fn link_at(text: &str, marker: &str, destination: &str) -> (String, usize, usize) {
    let (line, column) = locate(text, marker);
    (destination.to_owned(), line, column)
}

fn links(text: &str) -> Vec<(String, usize, usize)> {
    parse_markdown(text)
        .links
        .into_iter()
        .map(|link| (link.destination, link.line, link.column))
        .collect()
}

fn anchors(text: &str) -> HashSet<String> {
    parse_markdown(text).anchors
}

fn set(items: &[&str]) -> HashSet<String> {
    items.iter().map(|item| item.to_string()).collect()
}

fn issue(file: &str, line: usize, column: usize, destination: &str, reason: &'static str) -> Issue {
    Issue { file: file.to_owned(), line, column, destination: destination.to_owned(), reason }
}

fn issue_at(file: &str, text: &str, marker: &str, destination: &str, reason: &'static str) -> Issue {
    let (line, column) = locate(text, marker);
    issue(file, line, column, destination, reason)
}

fn expect_issues(root: &str, expected: Vec<Issue>, files: usize) {
    let report = check_folder(root).unwrap();
    assert_eq!(report.files, files);
    let key = |issue: &Issue| (issue.file.clone(), issue.line, issue.column);
    let mut actual = report.issues;
    let mut expected = expected;
    actual.sort_by_key(key);
    expected.sort_by_key(key);
    assert_eq!(actual, expected);
}

struct Output {
    code: i32,
    stdout: String,
    stderr: String,
}

fn run_cli(args: &[&str], cwd: &str) -> Output {
    let output = Command::new(env!("CARGO_BIN_EXE_mdlinks"))
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    Output {
        code: output.status.code().unwrap(),
        stdout: String::from_utf8(output.stdout).unwrap(),
        stderr: String::from_utf8(output.stderr).unwrap(),
    }
}

fn assert_cli(output: &Output, code: i32, stdout: &str, stderr: &str) {
    assert_eq!(output.stdout, stdout);
    assert_eq!(output.stderr, stderr);
    assert_eq!(output.code, code);
}

fn lines(text: &str) -> Vec<&str> {
    text.lines().collect()
}

mod slugify_tests {
    use super::*;

    fn slug(text: &str) -> String {
        slugify(text, &mut HashMap::new())
    }

    #[test]
    fn lowercases_text_and_replaces_each_space_with_a_hyphen() {
        assert_eq!(slug("Hello World"), "hello-world");
        assert_eq!(slug("FOO"), "foo");
    }

    #[test]
    fn replaces_each_consecutive_space_including_edges() {
        assert_eq!(slug("A  B"), "a--b");
        assert_eq!(slug(" Foo"), "-foo");
        assert_eq!(slug("Foo "), "foo-");
    }

    #[test]
    fn drops_punctuation_except_hyphens_and_underscores() {
        assert_eq!(slug("Hello, World!"), "hello-world");
        assert_eq!(slug("it's"), "its");
        assert_eq!(slug("a-b_c"), "a-b_c");
        assert_eq!(slug("C++ 2"), "c-2");
        assert_eq!(slug("100%"), "100");
        assert_eq!(slug("(foo)"), "foo");
    }

    #[test]
    fn appends_1_and_2_for_duplicate_slugs() {
        let mut seen = HashMap::new();
        assert_eq!(slugify("Foo", &mut seen), "foo");
        assert_eq!(slugify("foo", &mut seen), "foo-1");
        assert_eq!(slugify("FOO", &mut seen), "foo-2");
    }

    #[test]
    fn uses_foo_2_when_foo_1_is_already_taken() {
        let mut seen = HashMap::new();
        assert_eq!(slugify("Foo", &mut seen), "foo");
        assert_eq!(slugify("Foo-1", &mut seen), "foo-1");
        assert_eq!(slugify("Foo", &mut seen), "foo-2");
    }

    #[test]
    fn a_fresh_seen_map_starts_over() {
        assert_eq!(slug("Foo"), "foo");
        assert_eq!(slug("Foo"), "foo");
    }

    #[test]
    fn keeps_letters_marks_and_numbers_of_any_script() {
        assert_eq!(slug("Über Größe"), "über-größe");
        assert_eq!(slug("e\u{301}t\u{e9} 日本語 ١٢"), "e\u{301}t\u{e9}-日本語-١٢");
        assert_eq!(slug("Launch 🚀 day"), "launch--day");
    }
}

mod parse_markdown_tests {
    use super::*;

    #[test]
    fn reports_inline_image_and_reference_links_at_the_use_site() {
        let text = [
            "Intro [Guide](guide.md) here.",
            "",
            "Picture ![Shot](images/shot.png) end.",
            "",
            "Full [the docs][docs] please.",
            "",
            "Collapsed [docs][] too.",
            "",
            "Shortcut [docs] last.",
            "",
            "Undefined [nope] stays text.",
            "",
            "[docs]: guide.md#setup",
        ]
        .join("\n");
        assert_eq!(
            links(&text),
            vec![
                link_at(&text, "[Guide]", "guide.md"),
                link_at(&text, "![Shot]", "images/shot.png"),
                link_at(&text, "[the docs]", "guide.md#setup"),
                link_at(&text, "[docs][]", "guide.md#setup"),
                link_at(&text, "[docs] last", "guide.md#setup"),
            ]
        );
        assert!(anchors(&text).is_empty());
    }

    #[test]
    fn skips_fenced_indented_and_inline_code() {
        let text = [
            "Before `[span](span.md)` then [after](after.md).",
            "",
            "```js",
            "[hidden](hidden.md)",
            "# Fenced Heading",
            "```",
            "",
            "~~~",
            "[tilde](tilde.md)",
            "# Tilde Heading",
            "~~~",
            "",
            "    [indented](indented.md)",
            "",
            "# Real",
        ]
        .join("\n");
        assert_eq!(links(&text), vec![link_at(&text, "[after]", "after.md")]);
        assert_eq!(anchors(&text), set(&["real"]));
    }

    #[test]
    fn skips_scheme_protocol_relative_and_autolink_destinations() {
        let text = [
            "[web](https://example.com)",
            "[secure](http://example.com/a)",
            "[barehttp](http:foo)",
            "[barehttps](https:bar)",
            "[mail](mailto:a@b.c)",
            "[phone](tel:123)",
            "[proto](//cdn.example/a.png)",
            "Auto <https://example.com/auto> and <http://example.com>.",
            "[site][ext]",
            "",
            "[ext]: https://example.com/x",
            "",
            "Keep [mail file](mailto.md), [http file](http.md), and [tel file](tel.md).",
            "Keep [rel](./rel.md#part) and [root](/docs/a.md).",
        ]
        .join("\n");
        assert_eq!(
            links(&text),
            vec![
                link_at(&text, "[mail file]", "mailto.md"),
                link_at(&text, "[http file]", "http.md"),
                link_at(&text, "[tel file]", "tel.md"),
                link_at(&text, "[rel]", "./rel.md#part"),
                link_at(&text, "[root]", "/docs/a.md"),
            ]
        );
    }

    #[test]
    fn builds_anchors_from_atx_and_setext_headings() {
        let text = [
            "# Foo",
            "",
            "# foo",
            "",
            "# FOO",
            "",
            "## Second Level",
            "",
            "Setext Title",
            "============",
            "",
            "Hello, World!",
            "--------------",
            "",
            "# A_B  C",
        ]
        .join("\n");
        assert_eq!(
            anchors(&text),
            set(&["foo", "foo-1", "foo-2", "second-level", "setext-title", "hello-world", "a_b--c"])
        );
        assert_eq!(anchors("# Foo\n"), set(&["foo"]));
    }

    #[test]
    fn code_headings_do_not_consume_duplicate_suffixes() {
        let text = ["# Foo", "", "```", "# Foo", "```", "", "    # Foo", "", "# Foo"].join("\n");
        assert_eq!(anchors(&text), set(&["foo", "foo-1"]));
    }

    #[test]
    fn counts_columns_in_utf16_units() {
        // "é" is one unit, "😀" is two; the JavaScript version counts the same.
        assert_eq!(links("é😀 [a](x.md)"), vec![("x.md".to_owned(), 1, 5)]);
    }

    #[test]
    fn heading_text_drops_link_syntax_and_emphasis_underscores() {
        assert_eq!(anchors("# The [guide](g.md) for _you_"), set(&["the-guide-for-you"]));
        assert_eq!(anchors("# snake_case stays"), set(&["snake_case-stays"]));
    }
}

mod check_folder_tests {
    use super::*;

    #[test]
    fn reports_missing_files_and_missing_anchors() {
        let root = Root::new();
        let start = [
            "# Start",
            "",
            "Go [missing](missing.md) now.",
            "Stay [here](#start).",
            "Bad [anchor](#no-such).",
            "Other [page](guide.md#setup).",
            "Other bad [page](guide.md#nope).",
            "Pic ![alt](missing.png) here.",
            "See [ref use][ref].",
            "",
            "[ref]: gone.md",
            "",
            "# Hello, World!",
            "",
            "# A_B  C",
            "",
            "[punct](#hello-world)",
            "[under](#a_b--c)",
        ]
        .join("\n");
        root.write("docs/start.md", &start);
        root.write("docs/guide.md", "# Setup\n");
        let file = "docs/start.md";
        expect_issues(
            root.path(),
            vec![
                issue_at(file, &start, "[missing]", "missing.md", "missing-file"),
                issue_at(file, &start, "[anchor]", "#no-such", "missing-anchor"),
                issue_at(file, &start, "[page](guide.md#nope)", "guide.md#nope", "missing-anchor"),
                issue_at(file, &start, "![alt]", "missing.png", "missing-file"),
                issue_at(file, &start, "[ref use]", "gone.md", "missing-file"),
            ],
            2,
        );
    }

    #[test]
    fn checks_fragments_in_the_same_file_and_another_file() {
        let root = Root::new();
        let dup = ["# Foo", "", "# Foo-1", "", "# Foo", "", "[a](#foo)", "[b](#foo-1)", "[c](#foo-2)", "[d](#foo-3)"]
            .join("\n");
        let other =
            ["See [ok](dup.md#foo-2).", "See [bad](dup.md#foo-4).", "See [local](#here).", "", "# Here"].join("\n");
        root.write("dup.md", &dup);
        root.write("other.md", &other);
        expect_issues(
            root.path(),
            vec![
                issue_at("dup.md", &dup, "[d]", "#foo-3", "missing-anchor"),
                issue_at("other.md", &other, "[bad]", "dup.md#foo-4", "missing-anchor"),
            ],
            2,
        );
    }

    #[test]
    fn reports_case_mismatch_only_when_the_exact_path_is_absent() {
        let root = Root::new();
        let index = [
            "[bad](guide.md)",
            "[ok](Guide.md)",
            "[bad2](exact.md)",
            "[ok2](Exact.md)",
            "[bad3](/mdlinks-top.md)",
            "[ok3](/Mdlinks-Top.md)",
        ]
        .join("\n");
        let nested = ["[bad](../guide.md)", "[ok](../Guide.md)"].join("\n");
        root.write("docs/index.md", &index);
        root.write("docs/Guide.md", "# Guide\n");
        root.write("docs/Exact.md", "# Exact\n");
        root.write("docs/sub/a.md", &nested);
        root.write("Mdlinks-Top.md", "# Top\n");
        expect_issues(
            root.path(),
            vec![
                issue_at("docs/index.md", &index, "[bad]", "guide.md", "case-mismatch"),
                issue_at("docs/index.md", &index, "[bad2]", "exact.md", "case-mismatch"),
                issue_at("docs/index.md", &index, "[bad3]", "/mdlinks-top.md", "case-mismatch"),
                issue_at("docs/sub/a.md", &nested, "[bad]", "../guide.md", "case-mismatch"),
            ],
            5,
        );
    }

    #[test]
    fn resolves_relative_links_from_the_file_and_absolute_links_from_the_root() {
        let root = Root::new();
        let nested = [
            "[rel](../b.md)",
            "[up](../../mdlinks-top.md)",
            "[abs](/mdlinks-top.md)",
            "[absb](/docs/b.md)",
            "[absdir](/mdlinks-vault/)",
            "[bad](../missing.md)",
            "[badabs](/mdlinks-missing.md)",
        ]
        .join("\n");
        root.write("mdlinks-top.md", "# Top\n");
        root.write("docs/b.md", "# B\n");
        root.write("docs/sub/a.md", &nested);
        root.mkdir("mdlinks-vault");
        expect_issues(
            root.path(),
            vec![
                issue_at("docs/sub/a.md", &nested, "[bad]", "../missing.md", "missing-file"),
                issue_at("docs/sub/a.md", &nested, "[badabs]", "/mdlinks-missing.md", "missing-file"),
            ],
            3,
        );
    }

    #[test]
    fn strips_the_query_decodes_percent_20_once_and_accepts_a_directory() {
        let root = Root::new();
        let index = [
            "[space](my%20file.md)",
            "[query](my%20file.md?raw=1&y=2#hi)",
            "[badfrag](my%20file.md?raw=1&y=2#missing)",
            "[once](my%2520file.md)",
            "[dir](assets/)",
            "[baddir](missing-dir/)",
            "[rootdir](/mdlinks-vault/)",
            "[badroot](/mdlinks-missing-dir/)",
        ]
        .join("\n");
        root.write("docs/my file.md", "# Hi\n");
        root.write("docs/index.md", &index);
        root.mkdir("docs/assets");
        root.mkdir("mdlinks-vault");
        let file = "docs/index.md";
        expect_issues(
            root.path(),
            vec![
                issue_at(file, &index, "[badfrag]", "my%20file.md?raw=1&y=2#missing", "missing-anchor"),
                issue_at(file, &index, "[once]", "my%2520file.md", "missing-file"),
                issue_at(file, &index, "[baddir]", "missing-dir/", "missing-file"),
                issue_at(file, &index, "[badroot]", "/mdlinks-missing-dir/", "missing-file"),
            ],
            2,
        );
    }

    #[test]
    fn does_not_check_fragments_on_non_markdown_files() {
        let root = Root::new();
        let index =
            ["Look ![ok](pic.png#full) and [data](data.json#section).", "[bad](gone.png#full)"].join("\n");
        root.write("docs/index.md", &index);
        root.write("docs/pic.png", "png");
        root.write("docs/data.json", "{}");
        expect_issues(
            root.path(),
            vec![issue_at("docs/index.md", &index, "[bad]", "gone.png#full", "missing-file")],
            1,
        );
    }

    #[test]
    fn skips_node_modules_and_dot_folders_and_reports_forward_slash_paths() {
        let root = Root::new();
        let deep = "[x](nope.md)\n";
        let named = "[y](nope.md)\n";
        root.write("node_modules/pkg/readme.md", "[a](missing.md)\n");
        root.write("docs/node_modules/hidden.md", "[a](missing.md)\n");
        root.write(".git/readme.md", "[a](missing.md)\n");
        root.write("docs/.secret/readme.md", "[a](missing.md)\n");
        root.write("node_modules.md", named);
        root.write("docs/sub/deep.md", deep);
        root.write("docs/ok.md", "[t](there.md)\n");
        root.write("docs/there.md", "# There\n");
        root.write("pkg/readme.md", "# Pkg\n");
        root.write("notes.txt", "[a](missing.md)\n");
        root.write("docs/pic.txt", "text");
        expect_issues(
            root.path(),
            vec![
                issue_at("docs/sub/deep.md", deep, "[x]", "nope.md", "missing-file"),
                issue_at("node_modules.md", named, "[y]", "nope.md", "missing-file"),
            ],
            5,
        );
    }

    #[test]
    fn ignores_code_and_remote_destinations_while_scanning() {
        let root = Root::new();
        let body = [
            "# T",
            "",
            "[ok](#t)",
            "[web](https://example.com)",
            "[secure](http://example.com)",
            "[mail](mailto:a@b.c)",
            "[phone](tel:123)",
            "[proto](//cdn.example/x)",
            "",
            "```",
            "[hidden](hidden.md)",
            "```",
            "",
            "~~~",
            "[tilde](tilde.md)",
            "~~~",
            "",
            "    [indented](indented.md)",
            "",
            "Code `[span](span.md)` done.",
            "",
            "<https://example.com>",
        ]
        .join("\n");
        root.write("only.md", &body);
        expect_issues(root.path(), vec![], 1);
    }

    #[test]
    fn reports_an_empty_folder_as_zero_files() {
        let root = Root::new();
        expect_issues(root.path(), vec![], 0);
    }
}

mod cli_tests {
    use super::*;

    #[test]
    fn prints_one_sorted_line_per_issue_and_exits_1() {
        let root = Root::new();
        let a_line = "[missing](nope.md) and [also](nope2.md)";
        let docs_line = "Go [z](nope.md)";
        root.write("docs/a.md", &format!("\n{docs_line}"));
        root.write("b.md", "[z](missing-z.md)\n");
        root.write("a.md", &format!("# Title\n\n{a_line}"));
        let result = run_cli(&[root.path()], root.path());
        assert_eq!(result.code, 1);
        assert_eq!(
            lines(&result.stderr),
            vec![
                "a.md:3:1 missing-file \"nope.md\"".to_owned(),
                format!("a.md:3:{} missing-file \"nope2.md\"", a_line.find("[also]").unwrap() + 1),
                "b.md:1:1 missing-file \"missing-z.md\"".to_owned(),
                format!("docs/a.md:2:{} missing-file \"nope.md\"", docs_line.find("[z]").unwrap() + 1),
            ]
        );
        assert_eq!(result.stdout, "4 broken links in 3 files\n");
    }

    #[test]
    fn prints_the_summary_and_exits_0_when_the_tree_is_clean() {
        let root = Root::new();
        assert_cli(&run_cli(&[root.path()], root.path()), 0, "0 broken links in 0 files\n", "");
        root.write("a.md", "# Hi\n\n[b](b.md#hi)\n");
        root.write("b.md", "# Hi\n");
        assert_cli(&run_cli(&[root.path()], root.path()), 0, "0 broken links in 2 files\n", "");
    }

    #[test]
    fn uses_the_fixed_summary_wording_for_one_broken_link() {
        let root = Root::new();
        root.write("a.md", "[x](gone.md)\n");
        let result = run_cli(&[root.path()], root.path());
        assert_cli(&result, 1, "1 broken links in 1 files\n", "a.md:1:1 missing-file \"gone.md\"\n");
    }

    #[test]
    fn exits_2_when_given_more_than_one_argument() {
        let (first, second) = (Root::new(), Root::new());
        assert_eq!(run_cli(&[first.path(), second.path()], first.path()).code, 2);
    }

    #[test]
    fn exits_2_when_the_folder_does_not_exist() {
        let root = Root::new();
        let missing = format!("{}/no-such", root.path());
        assert_eq!(run_cli(&[&missing], root.path()).code, 2);
    }

    #[test]
    fn defaults_to_the_current_directory() {
        let root = Root::new();
        root.write("a.md", "# Hi\n\n[b](b.md#hi)\n");
        root.write("b.md", "# Hi\n");
        assert_cli(&run_cli(&[], root.path()), 0, "0 broken links in 2 files\n", "");
    }
}

mod run_tests {
    use super::*;

    fn code(args: &[&str]) -> i32 {
        run(args, &mut Vec::new(), &mut Vec::new())
    }

    #[test]
    fn returns_0_clean_1_broken_and_2_for_usage_or_a_missing_folder() {
        let root = Root::new();
        root.write("a.md", "# Hi\n\n[b](b.md#hi)\n");
        root.write("b.md", "# Hi\n");
        assert_eq!(code(&[root.path()]), 0);
        root.write("c.md", "[x](gone.md)\n");
        assert_eq!(code(&[root.path()]), 1);

        let other = Root::new();
        assert_eq!(code(&[root.path(), other.path()]), 2);
        assert_eq!(code(&[&format!("{}/no-such", root.path())]), 2);
    }

    #[test]
    fn writes_the_report_to_the_given_streams() {
        let root = Root::new();
        root.write("a.md", "[x](gone.md)\n");
        let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
        assert_eq!(run(&[root.path()], &mut stdout, &mut stderr), 1);
        assert_eq!(String::from_utf8(stdout).unwrap(), "1 broken links in 1 files\n");
        assert_eq!(String::from_utf8(stderr).unwrap(), "a.md:1:1 missing-file \"gone.md\"\n");
    }
}

mod review_findings {
    use super::*;

    #[test]
    fn reports_a_broken_link_nested_four_spaces_under_a_list_item() {
        let root = Root::new();
        let text = "- Top\n    - [nested](gone.md)\n";
        root.write("a.md", text);
        expect_issues(root.path(), vec![issue_at("a.md", text, "[nested]", "gone.md", "missing-file")], 1);
    }

    #[cfg(unix)]
    #[test]
    fn reports_broken_links_when_an_ancestor_directory_is_not_listable() {
        use std::os::unix::fs::PermissionsExt;
        let root = Root::new();
        let text = "# T\n\n[x](gone.md)\n";
        root.write("outer/docs/a.md", text);
        let outer = Path::new(root.path()).join("outer");
        fs::set_permissions(&outer, fs::Permissions::from_mode(0o311)).unwrap();
        let docs = format!("{}/outer/docs", root.path());
        let report = check_folder(&docs);
        fs::set_permissions(&outer, fs::Permissions::from_mode(0o755)).unwrap();
        let report = report.unwrap();
        assert_eq!(report.files, 1);
        assert_eq!(report.issues, vec![issue_at("a.md", text, "[x]", "gone.md", "missing-file")]);
    }

    #[test]
    fn reports_links_and_reference_definitions_wrapped_onto_the_next_line() {
        let root = Root::new();
        let text = [
            "See the [installation",
            "guide](gone.md) for details.",
            "",
            "Use [docs] too.",
            "",
            "[docs]:",
            "  gone2.md",
        ]
        .join("\n");
        root.write("a.md", &text);
        expect_issues(
            root.path(),
            vec![
                issue_at("a.md", &text, "[installation", "gone.md", "missing-file"),
                issue_at("a.md", &text, "[docs] too", "gone2.md", "missing-file"),
            ],
            1,
        );
    }

    #[test]
    fn skips_fenced_code_inside_a_blockquote() {
        let root = Root::new();
        let text = ["> Example:", ">", "> ```", "> [x](does-not-exist.md)", "> ```"].join("\n");
        root.write("a.md", &text);
        expect_issues(root.path(), vec![], 1);
    }

    #[test]
    fn anchors_an_atx_heading_inside_a_blockquote() {
        let root = Root::new();
        let text = ["> # Quoted Heading", "", "Jump to [it](#quoted-heading)."].join("\n");
        root.write("a.md", &text);
        expect_issues(root.path(), vec![], 1);
    }

    #[test]
    fn finding_8_an_unclosed_fence_in_a_list_item_does_not_swallow_the_rest() {
        let root = Root::new();
        let text = [
            "# Install",
            "",
            "1. Run this:",
            "",
            "   ```sh",
            "   npm i",
            "",
            "## Next section",
            "",
            "See [the guide](gone1.md) and [the notes](gone2.md).",
        ]
        .join("\n");
        root.write("a.md", &text);
        expect_issues(
            root.path(),
            vec![
                issue_at("a.md", &text, "[the guide]", "gone1.md", "missing-file"),
                issue_at("a.md", &text, "[the notes]", "gone2.md", "missing-file"),
            ],
            1,
        );
    }
}

/// The acceptance criteria of `SPEC-json.md`, numbered as there.
mod spec_json {
    use super::*;

    fn fixture(name: char) -> Root {
        let root = Root::new();
        match name {
            'C' => {
                root.write("a.md", "# Hi\n\n[b](b.md#hi)\n");
                root.write("b.md", "# Hi\n");
            }
            'B' => {
                root.write("a.md", "# Title\n\n[missing](nope.md)\n");
                root.write("docs/guide.md", "# Guide\n");
                root.write(
                    "docs/start.md",
                    "# Start\n\nIntro one.\n\nIntro two.\n\n## Usage\nStart here [guide](guide.md#setup).\n",
                );
            }
            'E' => {
                root.write("readme.txt", "");
                root.write("node_modules/a.md", "[x](gone.md)\n");
                root.write(".git/x.md", "[x](gone.md)\n");
            }
            'O' => {
                root.write("B.md", "[x](gone.md)\n");
                root.write("a.md", "[x](gone.md)\n");
            }
            'K' => {
                root.write("a.md", "[x](Foo.md)\n");
                root.write("foo.md", "# Foo\n");
            }
            'N' => root.write("caf\u{e9}.md", "[x](<say \"hi\".md>)\n\n[y](a%20b.md)\n"),
            'D' => root.write("-name/a.md", "[x](gone.md)\n"),
            _ => unreachable!(),
        }
        root
    }

    fn doc_b_issues() -> Vec<Issue> {
        vec![
            issue("a.md", 3, 1, "nope.md", "missing-file"),
            issue("docs/start.md", 8, 12, "guide.md#setup", "missing-anchor"),
        ]
    }

    const DOC_B: &str = r#"{
  "version": 1,
  "root": "/tmp/t",
  "files": 3,
  "brokenLinks": 2,
  "issues": [
    {
      "file": "a.md",
      "line": 3,
      "column": 1,
      "destination": "nope.md",
      "reason": "missing-file"
    },
    {
      "file": "docs/start.md",
      "line": 8,
      "column": 12,
      "destination": "guide.md#setup",
      "reason": "missing-anchor"
    }
  ]
}
"#;

    const DOC_C: &str = r#"{
  "version": 1,
  "root": "/tmp/t",
  "files": 2,
  "brokenLinks": 0,
  "issues": []
}
"#;

    fn doc_u() -> String {
        format!(
            "{{\n  \"version\": 1,\n  \"error\": {{\n    \"code\": \"usage\",\n    \"message\": \"{USAGE}\"\n  }}\n}}\n"
        )
    }

    fn missing_folder_message() -> String {
        let message = check_folder(MISSING).unwrap_err().message;
        assert!(!message.is_empty() && !message.contains('\n'));
        message
    }

    #[test]
    fn c01_clean_tree_gives_doc_c() {
        let root = fixture('C');
        let result = run_cli(&["--json", root.path()], root.path());
        assert_cli(&result, 0, &json_report(root.path(), 2, &[]), "");
    }

    #[test]
    fn c02_broken_tree_gives_doc_b() {
        let root = fixture('B');
        let result = run_cli(&["--json", root.path()], root.path());
        assert_cli(&result, 1, &DOC_B.replace("/tmp/t", root.path()), "");
    }

    #[test]
    fn c03_flag_after_the_folder() {
        let root = fixture('B');
        let result = run_cli(&[root.path(), "--json"], root.path());
        assert_cli(&result, 1, &DOC_B.replace("/tmp/t", root.path()), "");
    }

    #[test]
    fn c04_repeated_flag() {
        let root = fixture('B');
        let result = run_cli(&["--json", "--json", root.path()], root.path());
        assert_cli(&result, 1, &DOC_B.replace("/tmp/t", root.path()), "");
    }

    #[test]
    fn c05_skipped_folders_give_files_0() {
        let root = fixture('E');
        let result = run_cli(&["--json", root.path()], root.path());
        assert_cli(&result, 0, &json_report(root.path(), 0, &[]), "");
    }

    #[test]
    fn c06_no_folder_scans_the_current_directory() {
        let root = fixture('C');
        let result = run_cli(&["--json"], root.path());
        assert_cli(&result, 0, &DOC_C.replace("/tmp/t", root.path()), "");
    }

    #[test]
    fn c07_uppercase_file_sorts_before_lowercase() {
        let root = fixture('O');
        let result = run_cli(&["--json", root.path()], root.path());
        let issues = [
            issue("B.md", 1, 1, "gone.md", "missing-file"),
            issue("a.md", 1, 1, "gone.md", "missing-file"),
        ];
        assert_cli(&result, 1, &json_report(root.path(), 2, &issues), "");
    }

    #[test]
    fn c08_case_mismatch() {
        let root = fixture('K');
        let result = run_cli(&["--json", root.path()], root.path());
        let issues = [issue("a.md", 1, 1, "Foo.md", "case-mismatch")];
        assert_cli(&result, 1, &json_report(root.path(), 2, &issues), "");
    }

    #[test]
    fn c09_raw_destinations_and_literal_non_ascii() {
        let root = fixture('N');
        let result = run_cli(&["--json", root.path()], root.path());
        let issues = [
            issue("caf\u{e9}.md", 1, 1, "say \"hi\".md", "missing-file"),
            issue("caf\u{e9}.md", 3, 1, "a%20b.md", "missing-file"),
        ];
        assert_cli(&result, 1, &json_report(root.path(), 1, &issues), "");
        assert!(result.stdout.starts_with('{'));
        assert!(result.stdout.contains("\"file\": \"caf\u{e9}.md\""));
        assert!(result.stdout.contains(r#""destination": "say \"hi\".md""#));
    }

    #[test]
    fn c10_unknown_flag_after_json_gives_doc_u() {
        let root = fixture('C');
        assert_cli(&run_cli(&["--json", "-x", root.path()], root.path()), 2, &doc_u(), "");
    }

    #[test]
    fn c11_unknown_flag_before_json_gives_doc_u() {
        let root = fixture('C');
        assert_cli(&run_cli(&["-x", "--json", root.path()], root.path()), 2, &doc_u(), "");
    }

    #[test]
    fn c12_two_folders_are_a_usage_error_even_when_one_is_missing() {
        let root = fixture('C');
        assert_cli(&run_cli(&["--json", MISSING, root.path()], root.path()), 2, &doc_u(), "");
    }

    #[test]
    fn c13_missing_folder_gives_an_io_error_document() {
        let root = Root::new();
        let message = missing_folder_message();
        let result = run_cli(&["--json", MISSING], root.path());
        assert_cli(&result, 2, &json_error("io-error", &message), "");
    }

    #[test]
    fn c14_json_with_a_value_is_a_text_mode_usage_error() {
        let root = fixture('C');
        assert_cli(&run_cli(&["--json=1", root.path()], root.path()), 2, "", &format!("{USAGE}\n"));
    }

    #[test]
    fn c15_text_mode_keeps_its_bytes() {
        let root = fixture('B');
        assert_cli(
            &run_cli(&[root.path()], root.path()),
            1,
            "2 broken links in 3 files\n",
            "a.md:3:1 missing-file \"nope.md\"\ndocs/start.md:8:12 missing-anchor \"guide.md#setup\"\n",
        );
    }

    #[test]
    fn c16_missing_folder_in_text_mode() {
        let root = Root::new();
        let message = missing_folder_message();
        assert_cli(&run_cli(&[MISSING], root.path()), 2, "", &format!("{message}\n"));
    }

    #[test]
    fn c17_dash_folder_with_a_dot_slash_prefix() {
        let root = fixture('D');
        let result = run_cli(&["--json", "./-name"], root.path());
        let issues = [issue("a.md", 1, 1, "gone.md", "missing-file")];
        assert_cli(&result, 1, &json_report(&format!("{}/-name", root.path()), 1, &issues), "");
    }

    #[test]
    fn c18_parse_args_json_report_and_json_error() {
        let args = |json, folder: &str, usage| Args { json, folder: folder.to_owned(), usage };
        assert_eq!(parse_args(&["-x", "--json"]), args(true, ".", true));
        assert_eq!(parse_args(&["--json=1"]), args(false, ".", true));
        assert_eq!(parse_args(&["--json", "docs"]), args(true, "docs", false));
        assert_eq!(json_report("/tmp/t", 3, &doc_b_issues()), DOC_B);
        assert_eq!(json_report("/tmp/t", 2, &[]), DOC_C);
        assert_eq!(
            json_error("io-error", "disk"),
            "{\n  \"version\": 1,\n  \"error\": {\n    \"code\": \"io-error\",\n    \"message\": \"disk\"\n  }\n}\n"
        );
    }
}
