# Oxipad

A lightweight, local code editor for Linux: a Rust ([Tauri 2](https://tauri.app)) backend with the
[Monaco](https://microsoft.github.io/monaco-editor/) editor as its front end. It has a Notepad++ style
menu bar and no npm step.

## Features

- Tabs, split view, and open tabs and unsaved text restored on the next start
- Go to file, find and replace, search in folder, command palette (`Ctrl+Shift+P`)
- Built-in terminal
- Git changes and compare with the last commit (read-only)
- Compare with the saved file or with another file
- Preview for Markdown, JSON, YAML and Mermaid
- Follows the system's light or dark theme; the terminal uses your default Konsole profile's colours and font
- Drag to resize the sidebar, split view, preview and terminal

## Requirements

Developed on Ubuntu 26.04. You need:

- Rust 1.95 or newer, installed with [rustup](https://rustup.rs)
- The Tauri system libraries. On Ubuntu:

      sudo apt install build-essential curl wget file libwebkit2gtk-4.1-dev \
        libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev

- `git`, for the Git features

See the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for other distributions.

## Build and install

    git clone https://github.com/mjaimin/oxipad.git
    cd oxipad
    cargo test  --release --manifest-path src-tauri/Cargo.toml
    cargo build --release --manifest-path src-tauri/Cargo.toml
    install -Dm755 src-tauri/target/release/oxipad ~/.local/bin/oxipad

The front end in `ui/` is embedded in the binary.

## Use

    oxipad [files or folder]

`Ctrl+Shift+P` lists every command with its shortcut.

Open tabs and unsaved text are kept in `~/.local/share/local.oxipad/session.json`
(readable only by you), so closing the window does not ask to save.

## Limits

- Files up to 20 MB
- Folder search skips hidden, git-ignored and over-2 MB files
- Git features are read-only

## Third-party code

`ui/vendor/` holds Monaco 0.52.2, xterm.js 5.5.0 (with its fit add-on), marked, DOMPurify, js-yaml,
smol-toml and Mermaid. Each keeps its own license: see `ui/vendor/licenses/` and
`ui/vendor/monaco/LICENSE`.

## License

[MIT](LICENSE). The bundled libraries in `ui/vendor/` keep their own licenses.
