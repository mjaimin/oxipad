mod files;
mod git;
mod term;

/// Files and folders named on the command line, as absolute paths.
#[tauri::command]
fn startup_paths() -> Vec<(String, bool)> {
    std::env::args_os()
        .skip(1)
        .filter_map(|a| std::fs::canonicalize(a).ok())
        .map(|p| (p.to_string_lossy().into_owned(), p.is_dir()))
        .collect()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(term::Terminals::default())
        .invoke_handler(tauri::generate_handler![
            startup_paths,
            files::read_file, files::write_file, files::stat_files, files::list_dir,
            files::walk_files, files::search, files::session_load, files::session_save,
            git::git_status, git::git_head, git::git_marks,
            term::term_open, term::term_write, term::term_resize, term::term_close, term::term_profile,
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Oxipad");
}
