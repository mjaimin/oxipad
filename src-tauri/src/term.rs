//! Shell sessions for the terminal panel.
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{collections::HashMap, io::{Read, Write}, sync::Mutex, thread};
use tauri::{ipc::Channel, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals(Mutex<HashMap<u32, Session>>);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Output is streamed to the page; an empty message means the shell has exited.
#[tauri::command]
pub fn term_open(state: State<Terminals>, id: u32, cwd: Option<String>, cols: u16, rows: u16, output: Channel<Vec<u8>>) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("Terminal: {e}");
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| fail(&e))?;
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
    let mut cmd = CommandBuilder::new(shell);
    cmd.env("TERM", "xterm-256color");
    match cwd.or_else(|| std::env::var("HOME").ok()) {
        Some(dir) => cmd.cwd(dir),
        None => {}
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| fail(&e))?;
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| fail(&e))?;
    let writer = pair.master.take_writer().map_err(|e| fail(&e))?;
    state.0.lock().unwrap().insert(id, Session { master: pair.master, writer, killer });
    thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buffer) {
            if n == 0 || output.send(buffer[..n].to_vec()).is_err() {
                break;
            }
        }
        let _ = output.send(Vec::new());
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub fn term_write(state: State<Terminals>, id: u32, data: String) -> Result<(), String> {
    let mut all = state.0.lock().unwrap();
    let session = all.get_mut(&id).ok_or("Terminal is closed")?;
    session.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(state: State<Terminals>, id: u32, cols: u16, rows: u16) {
    if let Some(s) = state.0.lock().unwrap().get(&id) {
        let _ = s.master.resize(size(cols, rows));
    }
}

#[tauri::command]
pub fn term_close(state: State<Terminals>, id: u32) {
    if let Some(mut s) = state.0.lock().unwrap().remove(&id) {
        let _ = s.killer.kill();
    }
}

/// The font and colours of the default Konsole profile, so the panel looks like the desktop's terminal.
#[derive(serde::Serialize)]
pub struct Profile {
    font: Option<String>,
    points: Option<f32>,
    colors: HashMap<String, String>,
}

/// Konsole's files are INI: "[Group]" headers followed by "Key=value" lines.
fn ini(text: &str, group: &str, key: &str) -> Option<String> {
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            inside = name == group;
        } else if let Some((k, v)) = line.split_once('=') {
            if inside && k.trim() == key {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

#[tauri::command]
pub fn term_profile() -> Option<Profile> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    let dir = |var: &str, fallback: &str| std::env::var_os(var).map(std::path::PathBuf::from).unwrap_or_else(|| home.join(fallback));
    let config = std::fs::read_to_string(dir("XDG_CONFIG_HOME", ".config").join("konsolerc")).ok()?;
    let data = [dir("XDG_DATA_HOME", ".local/share").join("konsole"), "/usr/share/konsole".into()];
    let read = |name: String| data.iter().find_map(|d| std::fs::read_to_string(d.join(&name)).ok());
    let profile = read(ini(&config, "Desktop Entry", "DefaultProfile")?)?;
    let scheme = read(format!("{}.colorscheme", ini(&profile, "Appearance", "ColorScheme")?))?;
    let font = ini(&profile, "Appearance", "Font");
    let mut parts = font.iter().flat_map(|f| f.split(','));

    let mut names = vec![("background".to_string(), "Background".to_string()), ("foreground".into(), "Foreground".into())];
    let ansi = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
    for (i, colour) in ansi.iter().enumerate() {
        let bright = format!("bright{}{}", colour[..1].to_uppercase(), &colour[1..]);
        names.push((colour.to_string(), format!("Color{i}")));
        names.push((bright, format!("Color{i}Intense")));
    }
    let colors = names
        .into_iter()
        .filter_map(|(key, group)| Some((key, format!("rgb({})", ini(&scheme, &group, "Color")?))))
        .collect();
    Some(Profile { font: parts.next().map(str::to_string), points: parts.next().and_then(|p| p.parse().ok()), colors })
}
