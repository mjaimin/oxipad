'use strict';
// Oxipad front end. Rust does the file, search, Git and terminal work.
const { invoke, Channel } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;
const dialog = window.__TAURI__.dialog;
const $ = id => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null));
  return n;
}
const base = p => p.split('/').pop();
const amdRequire = window.require;

let tabs = [], active = null, nextId = 1, folder = null, recent = [], mode = 'system';
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => mode === 'system' ? systemDark.matches : mode === 'dark';
let numbers = true, whitespace = false;
let wrap = true, minimap = true, editor, splitEditor = null, diffEditor = null, decorations, sessionReady = false;

const say = (text, bad) => { $('message').textContent = text; $('message').style.color = bad ? '#f85149' : ''; };
const guard = fn => async (...args) => { try { return await fn(...args); } catch (e) { say(String(e.message || e), true); } };
const current = () => tabs.find(t => t.id === active);
const dirty = t => t.model.getAlternativeVersionId() !== t.savedVersion;
const title = t => t.path ? base(t.path) : t.name;

// ---- tabs and documents ----
function languageFor(name) {
  const n = name.toLowerCase();
  if (n.endsWith('.toml')) return 'ini';
  if (n.endsWith('.mmd')) return 'plaintext';
  const hit = monaco.languages.getLanguages().find(l => l.extensions?.some(e => n.endsWith(e)) || l.filenames?.some(f => f.toLowerCase() === n));
  return hit?.id || 'plaintext';
}
function newTab({ path = null, name, text = '', encoding = 'UTF-8', eol = 'LF', mtime = 0, unsaved = false, language }) {
  const id = nextId++;
  name ||= path ? base(path) : `Untitled-${id}`;
  const model = monaco.editor.createModel(text, language || languageFor(path || name));
  model.setEOL(eol === 'CRLF' ? 1 : 0);
  const t = { id, path, name, model, encoding, mtime, view: null, marks: null, stale: false };
  t.savedVersion = unsaved ? -1 : model.getAlternativeVersionId();
  model.onDidChangeContent(() => { drawTabs(); later('session', saveSession, 800); later('marks', gitMarks, 500); later('preview', drawPreview, 300); });
  tabs.push(t);
  return t;
}
function select(id) {
  const t = tabs.find(x => x.id === id);
  if (!t) return;
  const old = current();
  if (old && editor.getModel() === old.model) old.view = editor.saveViewState();
  active = id;
  editor.setModel(t.model);
  splitEditor?.setModel(t.model);
  if (t.view) editor.restoreViewState(t.view);
  editor.updateOptions({ readOnly: !!t.readOnly });
  editor.focus();
  drawTabs(); drawStatus(); gitMarks(); drawPreview(); saveSession();
}
function drawTabs() {
  $('tabs').replaceChildren(...tabs.map((t, i) => {
    const tab = el('div', { className: 'tab', role: 'tab', tabIndex: 0, draggable: true, title: t.path || t.name },
      el('span', { textContent: (dirty(t) ? '● ' : '') + title(t) }),
      el('button', { textContent: '×', title: 'Close (Ctrl+W)', onclick: e => { e.stopPropagation(); closeTab(t.id); } }));
    tab.setAttribute('aria-selected', t.id === active);
    tab.onclick = () => select(t.id);
    tab.onkeydown = e => { if (e.key === 'Enter') select(t.id); };
    tab.onauxclick = e => { if (e.button === 1) closeTab(t.id); };
    tab.ondragstart = e => e.dataTransfer.setData('text/plain', String(i));
    tab.ondragover = e => e.preventDefault();
    tab.ondrop = e => {
      e.preventDefault();
      const [moved] = tabs.splice(Number(e.dataTransfer.getData('text/plain')), 1);
      if (moved) tabs.splice(i, 0, moved);
      drawTabs(); saveSession();
    };
    return tab;
  }));
  const t = current();
  if (t) getCurrentWindow().setTitle(`${dirty(t) ? '● ' : ''}${title(t)} — Oxipad`).catch(() => {});
}
function drawStatus() {
  const t = current();
  if (!t) return;
  const p = editor.getPosition(), sel = editor.getModel().getValueInRange(editor.getSelection()).length;
  $('position').textContent = `Ln ${p.lineNumber}, Col ${p.column}${sel ? ` (${sel} selected)` : ''}`;
  $('language').value = t.model.getLanguageId();
  $('encoding').value = t.encoding;
  $('eol').value = t.model.getEOL() === '\n' ? 'LF' : 'CRLF';
}

const openPath = guard(async (path, line, column) => {
  let t = tabs.find(x => x.path === path);
  if (!t) {
    const doc = await invoke('read_file', { path });
    t = tabs.find(x => x.path === doc.path);
    if (!t) {
      const spare = tabs.length === 1 && !tabs[0].path && !tabs[0].model.getValueLength() ? tabs[0] : null;
      t = newTab(doc);
      if (spare) dropTab(spare);
    }
  }
  recent = [t.path, ...recent.filter(p => p !== t.path)].slice(0, 20);
  select(t.id);
  if (line) { editor.setPosition({ lineNumber: line, column: column || 1 }); editor.revealLineInCenter(line); }
});
async function openDialog() {
  const picked = await dialog.open({ multiple: true, directory: false });
  for (const p of picked || []) await openPath(p);
}
async function save(t = current(), as = false) {
  if (!t) return false;
  try {
    let path = t.path;
    if (!path || as) {
      path = await dialog.save({ defaultPath: path || (folder ? `${folder}/${t.name}` : t.name) });
      if (!path) return false;
    } else {
      const [now] = await invoke('stat_files', { paths: [path] });
      if (now && t.mtime && now !== t.mtime &&
        !await dialog.ask(`${base(path)} was changed by another program. Overwrite it?`, { title: 'File changed on disk', kind: 'warning' })) return false;
    }
    const version = t.model.getAlternativeVersionId();
    t.mtime = await invoke('write_file', { path, text: t.model.getValue(), encoding: t.encoding });
    if (t.path !== path) { t.path = path; monaco.editor.setModelLanguage(t.model, languageFor(path)); }
    t.name = base(path); t.savedVersion = version; t.stale = false;
    recent = [path, ...recent.filter(p => p !== path)].slice(0, 20);
    say(`Saved ${path}`);
    drawTabs(); drawStatus(); saveSession(); refreshGit(); gitMarks();
    return true;
  } catch (e) { say(String(e), true); return false; }
}
function dropTab(t) {
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  if (active === t.id) {
    active = null;
    editor.setModel(null);
    splitEditor?.setModel(null);
    if (tabs.length) select(tabs[Math.min(i, tabs.length - 1)].id);
  }
  t.model.dispose();
}
async function closeTab(id = active) {
  const t = tabs.find(x => x.id === id);
  if (!t) return;
  if (dirty(t) && t.model.getValueLength()) {
    select(id);
    if (await dialog.ask(`Save changes to ${title(t)} before closing?`, { title: 'Unsaved changes', kind: 'warning', okLabel: 'Save', cancelLabel: 'Don’t save' })) {
      if (!await save(t)) return;
    } else if (!await dialog.ask(`Discard the changes to ${title(t)}? This cannot be undone.`, { title: 'Discard changes', kind: 'warning', okLabel: 'Discard', cancelLabel: 'Keep open' })) return;
  }
  closeDiff();
  dropTab(t);
  if (!tabs.length) select(newTab({}).id);
  drawTabs(); saveSession();
}

// ---- session: open tabs and unsaved text survive a restart or crash ----
const timers = {};
function later(key, fn, ms) { clearTimeout(timers[key]); timers[key] = setTimeout(fn, ms); }
function sessionData() {
  return JSON.stringify({
    folder, recent, theme: mode, termHeight, widths, wrap, minimap, numbers, whitespace, active: tabs.findIndex(t => t.id === active),
    tabs: tabs.map(t => ({
      path: t.path, name: t.name, encoding: t.encoding, eol: t.model.getEOL() === '\n' ? 'LF' : 'CRLF', language: t.model.getLanguageId(),
      mtime: t.mtime, text: !t.path || dirty(t) ? t.model.getValue() : null,
    })),
  });
}
async function saveSession() {
  if (!sessionReady) return;
  try { await invoke('session_save', { data: sessionData() }); } catch (e) { say(`Could not save the session: ${e}`, true); }
}
async function restore() {
  let s = {};
  try { s = JSON.parse(await invoke('session_load') || '{}'); } catch (e) { say(`Previous session could not be read: ${e}`, true); }
  recent = s.recent || []; mode = s.theme || 'system'; setTermHeight(s.termHeight || 240);
  for (const [id, width] of Object.entries(s.widths || {})) setWidth(id, width); wrap = s.wrap ?? true; minimap = s.minimap ?? true;
  numbers = s.numbers ?? true; whitespace = !!s.whitespace;
  applyLook();
  if (s.folder) await openFolder(s.folder);
  let wanted = null;
  for (const [i, x] of (s.tabs || []).entries()) {
    let t = null;
    if (x.text != null) {
      t = newTab({ ...x, unsaved: !!x.path || x.text !== '' });
    } else if (x.path) {
      try { t = newTab(await invoke('read_file', { path: x.path })); } catch { say(`${x.path} is no longer available`, true); }
    }
    if (t && i === s.active) wanted = t.id;
  }
  sessionReady = true;
  for (const [path, isDir] of await invoke('startup_paths')) {
    if (isDir) await openFolder(path); else { await openPath(path); wanted = active; }
  }
  if (!tabs.length) newTab({});
  select(wanted || tabs[0].id);
}

// ---- folder tree, search, git ----
async function tree(path, host, depth) {
  const entries = await invoke('list_dir', { path });
  host.replaceChildren(...entries.map(e => {
    const kids = el('div', { hidden: true });
    const row = el('button', { className: 'item', textContent: (e.dir ? '▸ ' : '   ') + e.name, title: e.path });
    row.style.paddingLeft = `${8 + depth * 12}px`;
    row.onclick = guard(async () => {
      if (!e.dir) return openPath(e.path);
      kids.hidden = !kids.hidden;
      row.textContent = (kids.hidden ? '▸ ' : '▾ ') + e.name;
      if (!kids.hidden) await tree(e.path, kids, depth + 1);
    });
    return el('div', {}, row, e.dir ? kids : null);
  }));
}
function showView(view) {
  $('sidebar').hidden = false;
  for (const b of $('sidetabs').children) b.setAttribute('aria-selected', b.dataset.view === view);
  for (const v of ['files', 'search', 'git']) $(`view-${v}`).hidden = v !== view;
  if (view === 'search') $('query').focus();
  if (view === 'git') refreshGit();
}
const openFolder = guard(async path => {
  path ||= await dialog.open({ directory: true });
  if (!path) return;
  folder = path;
  const host = el('div');
  $('view-files').replaceChildren(el('button', { className: 'item', textContent: `⟳ ${base(path) || '/'}`, title: `Refresh ${path}`, onclick: () => tree(path, host, 0) }), host);
  showView('files');
  await tree(path, host, 0);
  refreshGit(); saveSession();
});
$('searchform').onsubmit = guard(async e => {
  e.preventDefault();
  if (!folder) return say('Open a folder first', true);
  $('results').textContent = 'Searching…';
  let hits;
  try { hits = await invoke('search', { root: folder, query: $('query').value, isRegex: $('isregex').checked, caseSensitive: $('iscase').checked }); }
  catch (x) { $('results').textContent = String(x); return; }
  $('results').replaceChildren(
    el('div', { textContent: hits.length >= 2000 ? 'First 2000 matches' : `${hits.length} matches` }),
    ...hits.map(h => el('button', { className: 'item', title: `${h.path}:${h.line}`, onclick: () => openPath(h.path, h.line, h.column) },
      el('small', { textContent: `${h.path.slice(folder.length + 1)}:${h.line} ` }), h.text)));
});
const refreshGit = guard(async () => {
  const host = $('view-git');
  if (!folder) { host.textContent = 'Open a folder that is a Git repository.'; return; }
  let s;
  try { s = await invoke('git_status', { root: folder }); }
  catch { host.textContent = 'This folder is not a Git repository.'; $('branch').textContent = ''; return; }
  $('branch').textContent = `⎇ ${s.branch}${s.changes.length ? ` (${s.changes.length})` : ''}`;
  host.replaceChildren(
    el('button', { className: 'item', textContent: '⟳ Refresh', onclick: refreshGit }),
    ...(s.changes.length ? s.changes.map(c => el('button', {
      className: 'item', title: c.path, textContent: `${c.state.padEnd(2)}  ${c.path.slice(folder.length + 1) || c.path}`,
      onclick: guard(async () => { if (c.state.includes('D')) return say('That file was deleted'); await openPath(c.path); await compareHead(); }),
    })) : [el('div', { textContent: 'No changes.' })]));
});
const gitMarks = guard(async () => {
  const t = current();
  if (!t) return;
  const marks = t.path && t.model.getValueLength() < 2e6 ? await invoke('git_marks', { path: t.path, text: t.model.getValue() }) : [];
  if (current() !== t) return;
  decorations.set(marks.map(m => ({ range: new monaco.Range(m.start, 1, m.end, 1), options: { isWholeLine: true, linesDecorationsClassName: `git-${m.kind}` } })));
});

// ---- comparison, split, preview, format ----
function showDiff(originalText, label) {
  const t = current();
  closeDiff();
  $('diff').hidden = false;
  $('difftitle').textContent = `${label} ↔ ${title(t)} (current)`;
  diffEditor = monaco.editor.createDiffEditor($('diffhost'), { automaticLayout: true, originalEditable: false });
  diffEditor.setModel({ original: monaco.editor.createModel(originalText, t.model.getLanguageId()), modified: t.model });
}
function closeDiff() {
  if (!diffEditor) return;
  const { original } = diffEditor.getModel();
  diffEditor.dispose(); original.dispose(); diffEditor = null;
  $('diff').hidden = true;
}
const compareHead = guard(async () => {
  const t = current();
  const head = t.path && await invoke('git_head', { path: t.path });
  if (head == null) return say('This file has no committed version');
  showDiff(head, 'Last commit');
});
const compareSaved = guard(async () => {
  const t = current();
  if (!t.path) return say('This file has not been saved yet');
  showDiff((await invoke('read_file', { path: t.path })).text, 'Saved on disk');
});
const compareWith = guard(async () => {
  const other = await dialog.open({ multiple: false });
  if (other) showDiff((await invoke('read_file', { path: other })).text, base(other));
});
function toggleSplit() {
  if (splitEditor) { splitEditor.dispose(); splitEditor = null; $('split').hidden = true; return; }
  $('split').hidden = false;
  splitEditor = monaco.editor.create($('split'), { model: current().model, automaticLayout: true, wordWrap: wrap ? 'on' : 'off', minimap: { enabled: false } });
}
async function drawPreview() {
  if ($('preview').hidden) return;
  const t = current();
  if (!t) return;
  const text = t.model.getValue(), lang = t.model.getLanguageId(), name = title(t).toLowerCase(), host = $('preview');
  try {
    if (name.endsWith('.mmd') || name.endsWith('.mermaid')) {
      const { svg } = await mermaid.render('diagram' + Date.now(), text);
      host.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true }, ADD_TAGS: ['foreignObject'], HTML_INTEGRATION_POINTS: { foreignobject: true } });
    } else if (lang === 'json' || lang === 'yaml') {
      host.replaceChildren(node(lang === 'json' ? JSON.parse(text) : jsyaml.load(text), 'root', 0));
    } else {
      host.innerHTML = DOMPurify.sanitize(marked.parse(text), { FORBID_TAGS: ['style', 'form', 'iframe', 'img'] });
    }
  } catch (e) { host.replaceChildren(el('pre', { textContent: e.message })); }
}
// Collapsible tree for JSON and YAML.
function node(value, key, depth) {
  if (value === null || typeof value !== 'object') return el('div', { textContent: `${key}: ${JSON.stringify(value)}` });
  const entries = Object.entries(value), box = el('details', { open: depth < 2 },
    el('summary', { textContent: `${key} ${Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}` }));
  box.style.marginLeft = '12px';
  if (depth < 30) box.append(...entries.slice(0, 500).map(([k, v]) => node(v, k, depth + 1)));
  return box;
}
function togglePreview() { $('preview').hidden = !$('preview').hidden; drawPreview(); }

function formatXml(s) {
  const doc = new DOMParser().parseFromString(s, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('The XML is not well formed.');
  // Re-indenting mixed text would change its meaning.
  if (s.includes('<![CDATA[') || s.includes('<!--')) throw Error('Formatting XML with comments or CDATA is not supported.');
  let depth = 0;
  return s.replace(/>\s+</g, '><').trim().split(/(?<=>)(?=<)/).map(part => {
    if (part.startsWith('</')) depth--;
    const line = '  '.repeat(Math.max(depth, 0)) + part;
    if (/^<[^!?/][^>]*>$/.test(part) && !part.endsWith('/>')) depth++;
    return line;
  }).join('\n') + '\n';
}
const format = guard(async () => {
  const t = current(), lang = t.model.getLanguageId(), text = t.model.getValue(), name = title(t).toLowerCase();
  let out = null;
  if (lang === 'yaml') {
    if (/(^|\s)#/.test(text) && !await dialog.ask('Formatting YAML removes its comments. Continue?', { title: 'Format YAML', kind: 'warning' })) return;
    out = jsyaml.loadAll(text).map(d => jsyaml.dump(d)).join('---\n');
  } else if (name.endsWith('.toml')) {
    if (text.includes('#') && !await dialog.ask('Formatting TOML removes its comments. Continue?', { title: 'Format TOML', kind: 'warning' })) return;
    const toml = await import('./vendor/smol-toml.mjs');
    out = toml.stringify(toml.parse(text)) + '\n';
  } else if (lang === 'xml') {
    out = formatXml(text);
  } else {
    const action = editor.getAction('editor.action.formatDocument');
    if (!action?.isSupported()) return say('No formatter for this language');
    return action.run();
  }
  editor.pushUndoStop();
  editor.executeEdits('format', [{ range: t.model.getFullModelRange(), text: out }]);
  editor.pushUndoStop();
  say('Formatted');
});

// ---- terminal ----
let term = null, fit = null, termId = 0, konsole = null;
const PALETTES = {
  dark: { background: '#111111', foreground: '#dddddd' },
  light: { background: '#ffffff', foreground: '#222222', cursor: '#222222', selectionBackground: '#add6ff', white: '#6e7681', brightWhite: '#8b949e', yellow: '#7d6500', brightYellow: '#8a7000' },
};
// Following the system also means looking like the desktop's own terminal, when Konsole has a profile.
function termTheme() {
  const own = mode === 'system' && konsole?.colors;
  const theme = own ? { ...own, cursor: own.foreground, selectionBackground: '#8888884d' } : PALETTES[isDark() ? 'dark' : 'light'];
  $('terminal').style.background = theme.background;
  return theme;
}
const startTerminal = guard(async () => {
  const id = ++termId;
  term?.dispose();
  konsole = await invoke('term_profile').catch(() => null);
  const family = [konsole?.font, 'MesloLGS NF', 'DejaVu Sans Mono', 'Noto Sans Mono'].filter(Boolean).map(f => `'${f}'`).join(', ') + ', monospace';
  const fontSize = Math.round((konsole?.points || 10) * 4 / 3);
  // The terminal measures its character cells once, so the font has to be there first.
  await document.fonts.load(`${fontSize}px ${family}`).catch(() => {});
  term = new Terminal({ fontFamily: family, fontSize, cursorBlink: true, theme: termTheme() });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($('terminal'));
  fit.fit();
  const output = new Channel(), mine = term;
  output.onmessage = bytes => {
    if (bytes.length) mine.write(new Uint8Array(bytes));
    else mine.write('\r\n[shell exited — toggle the terminal to start a new one]\r\n', () => { if (id === termId) mine.exited = true; });
  };
  await invoke('term_open', { id, cwd: folder, cols: term.cols, rows: term.rows, output });
  mine.onData(data => invoke('term_write', { id, data }).catch(() => {}));
  mine.onResize(({ cols, rows }) => invoke('term_resize', { id, cols, rows }));
  // Ctrl+` hides the panel even while the shell has the keyboard.
  mine.attachCustomKeyEventHandler(e => !(e.ctrlKey && e.code === 'Backquote'));
  mine.focus();
});
async function toggleTerminal() {
  const box = $('terminal');
  box.hidden = !box.hidden;
  if (box.hidden) return editor.focus();
  if (!term || term.exited) { if (term) invoke('term_close', { id: termId }); await startTerminal(); }
  else { fit.fit(); term.focus(); }
}
new ResizeObserver(() => { if (fit && !$('terminal').hidden) fit.fit(); }).observe($('terminal'));

// The grip sits on the panel's top edge: dragging up makes the terminal taller.
let termHeight = 240;
function setTermHeight(height) {
  termHeight = Math.round(Math.max(60, Math.min(height, $('work').clientHeight - 100 || height)));
  $('terminal').style.height = `${termHeight}px`;
}
// Side panes: `grows` is +1 when dragging right widens the pane, -1 when dragging left does.
const widths = {};
function setWidth(id, width) {
  if (!width) return;
  const room = $(id).parentElement.clientWidth;
  widths[id] = Math.round(Math.max(120, Math.min(width, room - 150 || width)));
  $(id).style.flex = `0 1 ${widths[id]}px`;
  if (id === 'sidebar') $(id).style.width = `${widths[id]}px`;
}
function draggable(grip, start) {
  $(grip).onpointerdown = down => {
    if (down.button) return;
    down.preventDefault();
    const bar = down.currentTarget, move = start(down);
    bar.setPointerCapture(down.pointerId);
    bar.onpointermove = move;
    bar.onlostpointercapture = () => { bar.onpointermove = null; saveSession(); };
  };
}
draggable('termgrip', down => {
  const from = $('terminal').offsetHeight;
  return move => setTermHeight(from + down.clientY - move.clientY);
});
for (const [grip, id, grows] of [['sidegrip', 'sidebar', 1], ['splitgrip', 'split', -1], ['previewgrip', 'preview', -1]]) {
  draggable(grip, down => {
    const from = $(id).offsetWidth;
    return move => setWidth(id, from + grows * (move.clientX - down.clientX));
  });
}

// ---- palette, commands, keys ----
let items = [], shown = [], chosen = 0;
function palette(list, placeholder) {
  items = list; $('pinput').value = ''; $('pinput').placeholder = placeholder;
  filterPalette(); $('palette').showModal(); $('pinput').focus();
}
function filterPalette() {
  const words = $('pinput').value.toLowerCase().split(/\s+/).filter(Boolean);
  shown = items.filter(i => words.every(w => i.label.toLowerCase().includes(w))).slice(0, 100);
  chosen = 0; drawPalette();
}
function drawPalette() {
  $('plist').replaceChildren(...shown.map((i, n) => {
    const li = el('li', { onclick: () => runItem(n) }, el('span', { textContent: i.label }), el('small', { textContent: i.hint || '' }));
    li.setAttribute('aria-selected', n === chosen);
    return li;
  }));
  $('plist').children[chosen]?.scrollIntoView({ block: 'nearest' });
}
function runItem(n) { const i = shown[n]; $('palette').close(); if (i) setTimeout(guard(i.run)); }
$('pinput').oninput = filterPalette;
$('pinput').onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); chosen = (chosen + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % (shown.length || 1); drawPalette(); }
  if (e.key === 'Enter') { e.preventDefault(); runItem(chosen); }
};
const quickOpen = guard(async () => {
  const files = folder ? await invoke('walk_files', { root: folder }) : [];
  const all = [...new Set([...recent, ...files])];
  palette(all.map(p => ({ label: folder && p.startsWith(folder + '/') ? p.slice(folder.length + 1) : p, hint: recent.includes(p) ? 'recent' : '', run: () => openPath(p) })), 'Open a file by name');
});
const act = id => () => { editor.focus(); editor.getAction(id)?.run(); };
function applyLook() {
  document.documentElement.dataset.mode = isDark() ? 'dark' : 'light';
  monaco.editor.setTheme(isDark() ? 'vs-dark' : 'vs');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: isDark() ? 'dark' : 'default' });
  if (term) term.options.theme = termTheme();
  for (const e of [editor, splitEditor]) e?.updateOptions({ wordWrap: wrap ? 'on' : 'off' });
  editor.updateOptions({ minimap: { enabled: minimap }, lineNumbers: numbers ? 'on' : 'off', renderWhitespace: whitespace ? 'all' : 'selection' });
}
const setLook = change => () => { change(); applyLook(); drawPreview(); saveSession(); };
const commands = [
  ['New file', 'Ctrl+N', () => select(newTab({}).id)],
  ['Open file…', 'Ctrl+O', openDialog],
  ['Open folder…', 'Ctrl+Shift+O', () => openFolder()],
  ['Save', 'Ctrl+S', () => save()],
  ['Save as…', 'Ctrl+Shift+S', () => save(current(), true)],
  ['Save all', 'Ctrl+Alt+S', async () => { for (const t of tabs) if (dirty(t) && !await save(t)) break; }],
  ['Close tab', 'Ctrl+W', () => closeTab()],
  ['Open recent file…', 'Ctrl+R', () => palette(recent.map(p => ({ label: p, run: () => openPath(p) })), 'Recent files')],
  ['Go to file…', 'Ctrl+P', quickOpen],
  ['Find', 'Ctrl+F', act('actions.find')],
  ['Replace', 'Ctrl+H', act('editor.action.startFindReplaceAction')],
  ['Go to line…', 'Ctrl+G', act('editor.action.gotoLine')],
  ['Search in folder', 'Ctrl+Shift+F', () => showView('search')],
  ['Format document', 'Ctrl+Shift+I', format],
  ['Toggle sidebar', 'Ctrl+B', () => { $('sidebar').hidden = !$('sidebar').hidden; }],
  ['Split view', 'Ctrl+\\', toggleSplit],
  ['Preview Markdown / JSON / YAML / Mermaid', 'Ctrl+Shift+V', togglePreview],
  ['Compare with saved file', '', compareSaved],
  ['Compare with another file…', '', compareWith],
  ['Git: compare with last commit', 'Ctrl+Shift+G', compareHead],
  ['Git: show changes', '', () => showView('git')],
  ['Toggle terminal', 'Ctrl+`', toggleTerminal],
  ['Toggle word wrap', 'Alt+Z', setLook(() => { wrap = !wrap; })],
  ['Toggle minimap', '', setLook(() => { minimap = !minimap; })],
  ['Toggle light / dark theme', '', setLook(() => { mode = isDark() ? 'light' : 'dark'; })],
  ['Reload file from disk', '', async () => { const t = current(); if (t.path && (!dirty(t) || await dialog.ask('Discard your changes and reload?', { kind: 'warning' }))) await reload(t); }],
];
function commandPalette() {
  const own = commands.map(([label, hint, run]) => ({ label, hint, run }));
  const monacoActions = editor.getSupportedActions().filter(a => a.label).map(a => ({ label: `Editor: ${a.label}`, run: () => { editor.focus(); return a.run(); } }));
  palette([...own, ...monacoActions], 'Type a command');
}

systemDark.addEventListener('change', () => { if (editor) { applyLook(); drawPreview(); } });

function combo(e) {
  let key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (e.code === 'Backquote') key = '`';
  if (e.code === 'Backslash') key = '\\';
  return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + key;
}
addEventListener('keydown', e => {
  if (!editor || $('palette').open) return;
  if (e.key === 'Escape' && diffEditor) { e.preventDefault(); return closeDiff(); }
  const k = combo(e);
  // Leave ordinary Ctrl keys to the shell while it has focus.
  if ($('terminal').contains(e.target) && k !== 'Ctrl+`' && k !== 'Ctrl+Shift+P') return;
  if (k === 'Ctrl+Shift+P') { e.preventDefault(); e.stopPropagation(); return commandPalette(); }
  if (k === 'Ctrl+Tab' || k === 'Ctrl+Shift+Tab') {
    e.preventDefault();
    const i = tabs.findIndex(t => t.id === active);
    return select(tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length].id);
  }
  // Monaco handles find, replace and go to line itself when it has focus.
  if (['Ctrl+F', 'Ctrl+H', 'Ctrl+G'].includes(k) && e.target.closest('.monaco-editor')) return;
  const hit = commands.find(c => c[1] === k);
  if (hit) { e.preventDefault(); e.stopPropagation(); guard(hit[2])(); }
}, true);

// ---- changes made by other programs ----
async function reload(t) {
  const doc = await invoke('read_file', { path: t.path });
  const view = current() === t ? editor.saveViewState() : null;
  t.model.setValue(doc.text);
  t.model.setEOL(doc.eol === 'CRLF' ? 1 : 0);
  Object.assign(t, { encoding: doc.encoding, mtime: doc.mtime, stale: false, savedVersion: t.model.getAlternativeVersionId() });
  if (view) editor.restoreViewState(view);
  drawTabs(); drawStatus();
}
let checking = false;
const checkDisk = guard(async () => {
  if (checking) return;
  checking = true;
  try {
    const open = tabs.filter(t => t.path);
    const times = await invoke('stat_files', { paths: open.map(t => t.path) });
    for (const [i, t] of open.entries()) {
      if (times[i] === t.mtime) continue;
      if (!times[i]) { t.savedVersion = -1; t.mtime = 0; say(`${title(t)} was deleted on disk; saving will recreate it`, true); drawTabs(); }
      else if (!dirty(t)) { await reload(t); say(`${title(t)} was reloaded after changing on disk`); }
      else if (!t.stale) { t.stale = true; say(`${title(t)} changed on disk; you also have unsaved changes`, true); }
    }
  } finally { checking = false; }
});

// ---- start ----
window.MonacoEnvironment = { getWorker: () => new Worker('worker.js') };
amdRequire.config({ paths: { vs: 'vendor/monaco/vs' } });
amdRequire(['vs/editor/editor.main'], guard(async () => {
  editor = monaco.editor.create($('editor'), { model: null, automaticLayout: true, fontSize: 14, scrollBeyondLastLine: false, multiCursorModifier: 'alt' });
  decorations = editor.createDecorationsCollection();
  editor.onDidChangeCursorSelection(drawStatus);
  $('language').replaceChildren(...monaco.languages.getLanguages().map(l => l.id).sort().map(id => el('option', { textContent: id })));
  $('language').onchange = e => { monaco.editor.setModelLanguage(current().model, e.target.value); drawPreview(); saveSession(); };
  $('eol').onchange = e => current().model.pushEOL(e.target.value === 'CRLF' ? 1 : 0);
  $('encoding').onchange = e => { const t = current(); t.encoding = e.target.value; t.savedVersion = -1; drawTabs(); };
  for (const b of $('sidetabs').children) b.onclick = () => showView(b.dataset.view);
  $('diffclose').onclick = closeDiff;
  await restore();
  setInterval(checkDisk, 2000);
  // Unsaved text is kept in the session, so closing the window never loses it.
  await getCurrentWindow().onCloseRequested(async event => {
    event.preventDefault();
    try { await invoke('session_save', { data: sessionData() }); }
    catch (e) { if (!await dialog.ask(`The session could not be saved (${e}). Close anyway?`, { kind: 'warning' })) return; }
    await getCurrentWindow().destroy();
  });
  say('Ready');
}));
