//! Folder scan: resolves every link of every `*.md` file against the disk.
//!
//! Paths are kept as strings with `/` separators and resolved lexically, the
//! way Node's `path.resolve` does on POSIX. Windows is not supported.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fmt;
use std::fs::{self, Metadata};
use std::io;
use std::rc::Rc;

use crate::parser::{parse_markdown, Parsed};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    /// Relative to the scanned root, with forward slashes.
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub destination: String,
    /// `missing-file`, `missing-anchor` or `case-mismatch`.
    pub reason: &'static str,
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    pub issues: Vec<Issue>,
    pub files: usize,
}

/// A file system error with a message in the form Node prints,
/// e.g. `ENOENT: no such file or directory, scandir '/tmp/no-such'`.
#[derive(Debug, Clone)]
pub struct FsError {
    pub message: String,
    /// The path does not exist or cannot be reached (ENOENT, ENOTDIR, EACCES).
    missing: bool,
}

impl fmt::Display for FsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for FsError {}

impl FsError {
    fn new(error: &io::Error, syscall: &str, path: &str) -> Self {
        let known = match error.raw_os_error() {
            Some(1) => Some(("EPERM", "operation not permitted")),
            Some(2) => Some(("ENOENT", "no such file or directory")),
            Some(5) => Some(("EIO", "i/o error")),
            Some(13) => Some(("EACCES", "permission denied")),
            Some(20) => Some(("ENOTDIR", "not a directory")),
            Some(21) => Some(("EISDIR", "illegal operation on a directory")),
            Some(24) => Some(("EMFILE", "too many open files")),
            _ => None,
        };
        let message = match known {
            Some((code, text)) => format!("{code}: {text}, {syscall} '{path}'"),
            None => format!("{error}, {syscall} '{path}'"),
        };
        let missing = matches!(error.raw_os_error(), Some(2 | 13 | 20));
        FsError { message, missing }
    }
}

struct DirEntry {
    name: String,
    is_dir: bool,
    is_file: bool,
}

/// Lexical `path.resolve(base, path)` for an absolute `base`.
pub fn resolve(base: &str, path: &str) -> String {
    let mut segments: Vec<&str> = Vec::new();
    let bases = if path.starts_with('/') { "" } else { base };
    for segment in bases.split('/').chain(path.split('/')) {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            _ => segments.push(segment),
        }
    }
    format!("/{}", segments.join("/"))
}

fn dirname(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) | None => "/",
        Some(index) => &path[..index],
    }
}

fn join(folder: &str, name: &str) -> String {
    if folder.ends_with('/') {
        format!("{folder}{name}")
    } else {
        format!("{folder}/{name}")
    }
}

/// `path.extname(path).toLowerCase() === '.md'`
fn is_markdown(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        Some(dot) if dot > 0 => name[dot..].eq_ignore_ascii_case(".md"),
        _ => false,
    }
}

/// Order of JavaScript's `<` on strings: by UTF-16 code unit.
fn compare_utf16(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        a.cmp(b)
    } else {
        a.encode_utf16().cmp(b.encode_utf16())
    }
}

struct Checker {
    root: String,
    documents: HashMap<String, Rc<Parsed>>,
    directories: HashMap<String, Result<Rc<Vec<DirEntry>>, FsError>>,
}

impl Checker {
    fn read_directory(&mut self, folder: &str) -> Result<Rc<Vec<DirEntry>>, FsError> {
        if let Some(cached) = self.directories.get(folder) {
            return cached.clone();
        }
        let list = || -> io::Result<Vec<DirEntry>> {
            let mut entries = Vec::new();
            for entry in fs::read_dir(folder)? {
                let entry = entry?;
                // Like Node's Dirent, this does not follow symlinks.
                let kind = entry.file_type()?;
                entries.push(DirEntry {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    is_dir: kind.is_dir(),
                    is_file: kind.is_file(),
                });
            }
            Ok(entries)
        };
        let result = list().map(Rc::new).map_err(|error| FsError::new(&error, "scandir", folder));
        self.directories.insert(folder.to_owned(), result.clone());
        result
    }

    fn read_document(&mut self, file: &str) -> Result<Rc<Parsed>, FsError> {
        if let Some(cached) = self.documents.get(file) {
            return Ok(cached.clone());
        }
        let bytes = fs::read(file).map_err(|error| FsError::new(&error, "open", file))?;
        let parsed = Rc::new(parse_markdown(&String::from_utf8_lossy(&bytes)));
        self.documents.insert(file.to_owned(), parsed.clone());
        Ok(parsed)
    }

    fn walk(&mut self, folder: &str, files: &mut Vec<String>) -> Result<(), FsError> {
        for entry in self.read_directory(folder)?.iter() {
            let file = join(folder, &entry.name);
            if entry.is_dir && entry.name != "node_modules" && !entry.name.starts_with('.') {
                self.walk(&file, files)?;
            } else if entry.is_file && entry.name.ends_with(".md") {
                files.push(file);
            }
        }
        Ok(())
    }

    fn stat(path: &str) -> Result<Metadata, FsError> {
        fs::metadata(path).map_err(|error| FsError::new(&error, "stat", path))
    }

    /// The file a target names, matched exactly or, failing that, without
    /// regard to case. `None` when nothing matches.
    fn find_target(&mut self, target: &str) -> Result<Option<(String, Metadata)>, FsError> {
        match Self::stat(target) {
            Ok(info) => return Ok(Some((target.to_owned(), info))),
            Err(error) if error.missing => {}
            Err(error) => return Err(error),
        }

        // Walk from the root, one segment at a time, looking each one up in
        // its directory listing.
        fn segments(path: &str) -> Vec<String> {
            path.split('/').filter(|s| !s.is_empty()).map(str::to_owned).collect()
        }
        let from = segments(&self.root);
        let to = segments(target);
        let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
        let mut file = self.root.clone();
        for _ in common..from.len() {
            file = dirname(&file).to_owned();
        }
        let found = (|| -> Result<Option<(String, Metadata)>, FsError> {
            for segment in &to[common..] {
                let entries = self.read_directory(&file)?;
                let lower = segment.to_lowercase();
                let matched = entries
                    .iter()
                    .find(|entry| entry.name == *segment)
                    .or_else(|| entries.iter().find(|entry| entry.name.to_lowercase() == lower));
                let Some(matched) = matched else { return Ok(None) };
                file = join(&file, &matched.name);
            }
            let info = Self::stat(&file)?;
            Ok(Some((file, info)))
        })();
        match found {
            Err(error) if error.missing => Ok(None),
            other => other,
        }
    }

    fn issue_reason(
        &mut self,
        file: &str,
        destination: &str,
        parsed: &Parsed,
    ) -> Result<Option<&'static str>, FsError> {
        let (before_hash, fragment) = match destination.split_once('#') {
            Some((before, fragment)) => (before, fragment.replace("%20", " ")),
            None => (destination, String::new()),
        };
        let pathname = before_hash.split('?').next().unwrap_or("").replace("%20", " ");
        if pathname.is_empty() {
            if !fragment.is_empty() && !parsed.anchors.contains(&fragment) {
                return Ok(Some("missing-anchor"));
            }
            return Ok(None);
        }

        let target = if pathname.starts_with('/') {
            resolve(&self.root, &format!(".{pathname}"))
        } else {
            resolve(dirname(file), &pathname)
        };
        let Some((found, info)) = self.find_target(&target)? else {
            return Ok(Some("missing-file"));
        };
        if pathname.ends_with('/') && !info.is_dir() {
            return Ok(Some("missing-file"));
        }
        if found != target {
            return Ok(Some("case-mismatch"));
        }
        if !fragment.is_empty()
            && info.is_file()
            && is_markdown(&target)
            && !self.read_document(&target)?.anchors.contains(&fragment)
        {
            return Ok(Some("missing-anchor"));
        }
        Ok(None)
    }
}

/// The current directory, as the base for relative paths.
pub fn current_dir() -> String {
    std::env::current_dir()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "/".to_owned())
}

/// Scans `root` for `*.md` files, skipping `node_modules` and dot folders,
/// and reports every broken link.
pub fn check_folder(root: &str) -> Result<Report, FsError> {
    let root = resolve(&current_dir(), root);
    let mut checker = Checker {
        root: root.clone(),
        documents: HashMap::new(),
        directories: HashMap::new(),
    };
    let mut files = Vec::new();
    checker.walk(&root, &mut files)?;

    let mut issues = Vec::new();
    for file in &files {
        let parsed = checker.read_document(file)?;
        let relative = file[root.len()..].trim_start_matches('/');
        for link in &parsed.links {
            if let Some(reason) = checker.issue_reason(file, &link.destination, &parsed)? {
                issues.push(Issue {
                    file: relative.to_owned(),
                    line: link.line,
                    column: link.column,
                    destination: link.destination.clone(),
                    reason,
                });
            }
        }
    }
    issues.sort_by(|a, b| {
        compare_utf16(&a.file, &b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
    });
    Ok(Report { issues, files: files.len() })
}
