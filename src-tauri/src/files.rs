//! File access, folder listing, search and session storage.
use encoding_rs::{UTF_16BE, UTF_16LE, WINDOWS_1252};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Serialize;
use std::{fs, io::Write, path::{Path, PathBuf}, time::UNIX_EPOCH};
use tauri::Manager;

const MAX_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Serialize)]
pub struct Doc {
    pub path: String,
    pub text: String,
    pub encoding: String,
    pub eol: String,
    pub mtime: u64,
}

pub fn mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn err(path: &Path, e: std::io::Error) -> String {
    format!("{}: {e}", path.display())
}

pub fn decode(bytes: &[u8]) -> Result<(String, &'static str), String> {
    if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        return String::from_utf8(rest.to_vec()).map(|s| (s, "UTF-8 BOM")).map_err(|_| "Invalid UTF-8".into());
    }
    for (bom, encoding, name) in [(b"\xFF\xFE", UTF_16LE, "UTF-16 LE"), (b"\xFE\xFF", UTF_16BE, "UTF-16 BE")] {
        if let Some(rest) = bytes.strip_prefix(bom) {
            let (text, bad) = encoding.decode_without_bom_handling(rest);
            return if bad { Err("Invalid UTF-16".into()) } else { Ok((text.into_owned(), name)) };
        }
    }
    if bytes.contains(&0) {
        return Err("This looks like a binary file.".into());
    }
    Ok(match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_string(), "UTF-8"),
        Err(_) => (WINDOWS_1252.decode_without_bom_handling(bytes).0.into_owned(), "Windows-1252"),
    })
}

pub fn encode(text: &str, encoding: &str) -> Result<Vec<u8>, String> {
    Ok(match encoding {
        "UTF-8 BOM" => [b"\xEF\xBB\xBF", text.as_bytes()].concat(),
        "UTF-16 LE" => [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect(),
        "UTF-16 BE" => [0xFE, 0xFF].into_iter().chain(text.encode_utf16().flat_map(u16::to_be_bytes)).collect(),
        "Windows-1252" => {
            let (bytes, _, lost) = WINDOWS_1252.encode(text);
            if lost {
                return Err("Some characters do not exist in Windows-1252. Choose UTF-8.".into());
            }
            bytes.into_owned()
        }
        _ => text.as_bytes().to_vec(),
    })
}

#[tauri::command]
pub fn read_file(path: String) -> Result<Doc, String> {
    let p = Path::new(&path);
    let meta = fs::metadata(p).map_err(|e| err(p, e))?;
    if !meta.is_file() {
        return Err(format!("{path} is not a regular file."));
    }
    if meta.len() > MAX_BYTES {
        return Err("Files over 20 MB are not supported.".into());
    }
    let stamp = mtime(p);
    let (text, encoding) = decode(&fs::read(p).map_err(|e| err(p, e))?)?;
    let eol = if text.contains("\r\n") { "CRLF" } else { "LF" };
    let full = fs::canonicalize(p).map_err(|e| err(p, e))?;
    Ok(Doc { path: full.to_string_lossy().into_owned(), text, encoding: encoding.into(), eol: eol.into(), mtime: stamp })
}

/// Writes through a temporary file so a crash cannot leave a half-written document.
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    // Write to a symlink's target rather than replacing the link.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let name = target.file_name().ok_or("Invalid file name")?.to_string_lossy();
    let temp = target.with_file_name(format!(".{name}.oxipad-{}", std::process::id()));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(data)?;
        if let Ok(meta) = fs::metadata(&target) {
            // Not every filesystem supports changing permissions.
            let _ = file.set_permissions(meta.permissions());
        }
        file.sync_all()?;
        fs::rename(&temp, &target)
    })();
    result.map_err(|e| {
        let _ = fs::remove_file(&temp);
        err(&target, e)
    })
}

#[tauri::command]
pub fn write_file(path: String, text: String, encoding: String) -> Result<u64, String> {
    let p = Path::new(&path);
    atomic_write(p, &encode(&text, &encoding)?)?;
    Ok(mtime(p))
}

/// Modification times; zero means the file no longer exists.
#[tauri::command]
pub fn stat_files(paths: Vec<String>) -> Vec<u64> {
    paths.iter().map(|p| mtime(Path::new(p))).collect()
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
}

#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let p = Path::new(&path);
    let mut out: Vec<Entry> = fs::read_dir(p)
        .map_err(|e| err(p, e))?
        .flatten()
        .filter(|e| e.file_name() != ".git")
        .map(|e| Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            path: e.path().to_string_lossy().into_owned(),
            dir: e.path().is_dir(),
        })
        .collect();
    out.sort_by_key(|e| (!e.dir, e.name.to_lowercase()));
    Ok(out)
}

/// Files below a folder, skipping hidden and git-ignored ones.
fn walk(root: &str) -> impl Iterator<Item = PathBuf> {
    WalkBuilder::new(root)
        .require_git(false)
        .build()
        .flatten()
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .map(|e| e.into_path())
}

#[tauri::command(async)]
pub fn walk_files(root: String) -> Vec<String> {
    walk(&root).take(20_000).map(|p| p.to_string_lossy().into_owned()).collect()
}

#[derive(Serialize)]
pub struct Hit {
    path: String,
    line: usize,
    column: usize,
    text: String,
}

#[tauri::command(async)]
pub fn search(root: String, query: String, is_regex: bool, case_sensitive: bool) -> Result<Vec<Hit>, String> {
    if query.is_empty() {
        return Ok(vec![]);
    }
    let pattern = if is_regex { query } else { regex::escape(&query) };
    let re = RegexBuilder::new(&pattern).case_insensitive(!case_sensitive).build().map_err(|e| e.to_string())?;
    let mut hits = Vec::new();
    for path in walk(&root) {
        if fs::metadata(&path).map_or(true, |m| m.len() > 2 * 1024 * 1024) {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else { continue };
        if text.contains('\0') {
            continue;
        }
        for (i, line) in text.lines().enumerate() {
            if let Some(m) = re.find(line) {
                // Monaco counts columns in UTF-16 units.
                let column = line[..m.start()].encode_utf16().count() + 1;
                hits.push(Hit { path: path.to_string_lossy().into_owned(), line: i + 1, column, text: line.trim().chars().take(200).collect() });
                if hits.len() >= 2000 {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
}

fn session_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| err(&dir, e))?;
    Ok(dir.join("session.json"))
}

#[tauri::command]
pub fn session_load(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let p = session_path(&app)?;
    match fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(&p, e)),
    }
}

#[tauri::command]
pub fn session_save(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let p = session_path(&app)?;
    atomic_write(&p, data.as_bytes())?;
    // Unsaved text may be private.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodings_round_trip() {
        for name in ["UTF-8", "UTF-8 BOM", "UTF-16 LE", "UTF-16 BE", "Windows-1252"] {
            let bytes = encode("café\r\nline", name).unwrap();
            assert_eq!(decode(&bytes).unwrap(), ("café\r\nline".to_string(), name));
        }
        assert!(decode(b"a\0b").is_err());
        assert!(encode("ગુજરાતી", "Windows-1252").is_err());
    }

    #[test]
    fn save_keeps_links_and_permissions() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("oxipad-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (file, link) = (dir.join("run.sh"), dir.join("link"));
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&file, &link).unwrap();
        write_file(link.to_string_lossy().into(), "new".into(), "UTF-8".into()).unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(search(dir.to_string_lossy().into(), "NE.".into(), true, false).unwrap().len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
