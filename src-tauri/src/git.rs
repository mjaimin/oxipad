//! Read-only Git information, using the installed git command.
use serde::Serialize;
use similar::{DiffOp, TextDiff};
use std::{path::Path, process::Command};

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        // Do not let a repository's settings run programs just because it was opened.
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-C"])
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Serialize)]
pub struct Change {
    state: String,
    path: String,
}

#[derive(Serialize)]
pub struct Status {
    branch: String,
    changes: Vec<Change>,
}

#[tauri::command(async)]
pub fn git_status(root: String) -> Result<Status, String> {
    let dir = Path::new(&root);
    let top = String::from_utf8_lossy(&git(dir, &["rev-parse", "--show-toplevel"])?).trim().to_string();
    let branch = git(dir, &["branch", "--show-current"]).map(|b| String::from_utf8_lossy(&b).trim().to_string())?;
    let raw = git(dir, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])?;
    let mut parts = raw.split(|b| *b == 0).filter(|p| p.len() > 3);
    let mut changes = Vec::new();
    while let Some(p) = parts.next() {
        let state = String::from_utf8_lossy(&p[..2]).trim().to_string();
        let path = format!("{top}/{}", String::from_utf8_lossy(&p[3..]));
        // Renames and copies are followed by the old name.
        if p[0] == b'R' || p[0] == b'C' {
            parts.next();
        }
        changes.push(Change { state, path });
        if changes.len() >= 500 {
            break;
        }
    }
    Ok(Status { branch: if branch.is_empty() { "detached HEAD".into() } else { branch }, changes })
}

/// The committed version of a file, or None if it is not tracked.
#[tauri::command(async)]
pub fn git_head(path: String) -> Option<String> {
    let p = Path::new(&path);
    let name = p.file_name()?.to_str()?;
    let bytes = git(p.parent()?, &["show", &format!("HEAD:./{name}")]).ok()?;
    String::from_utf8(bytes).ok()
}

#[derive(Serialize)]
pub struct Mark {
    kind: &'static str,
    start: usize,
    end: usize,
}

/// Line ranges of the editor text that differ from the committed version.
pub fn marks(old: &str, new: &str) -> Vec<Mark> {
    let old = old.replace("\r\n", "\n");
    let new = new.replace("\r\n", "\n");
    TextDiff::from_lines(&old, &new)
        .ops()
        .iter()
        .filter_map(|op| match *op {
            DiffOp::Equal { .. } => None,
            DiffOp::Insert { new_index, new_len, .. } => Some(Mark { kind: "added", start: new_index + 1, end: new_index + new_len }),
            DiffOp::Replace { new_index, new_len, .. } => Some(Mark { kind: "changed", start: new_index + 1, end: new_index + new_len }),
            DiffOp::Delete { new_index, .. } => Some(Mark { kind: "removed", start: new_index.max(1), end: new_index.max(1) }),
        })
        .collect()
}

#[tauri::command(async)]
pub fn git_marks(path: String, text: String) -> Vec<Mark> {
    git_head(path).map_or_else(Vec::new, |head| marks(&head, &text))
}

#[cfg(test)]
mod tests {
    #[test]
    fn line_marks() {
        let m = super::marks("a\nb\nc\n", "a\nB\nc\nd\n");
        let got: Vec<_> = m.iter().map(|m| (m.kind, m.start, m.end)).collect();
        assert_eq!(got, [("changed", 2, 2), ("added", 4, 4)]);
    }
}
