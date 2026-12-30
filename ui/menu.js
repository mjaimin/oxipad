'use strict';
// Menu bar in the style of Notepad++. Uses the commands and editor from app.js.
// An item is [label, shortcut, run, checked?]; '-' is a separator; {label, items} is a submenu.
const named = label => { const c = commands.find(x => x[0] === label); return [c[0], c[1], c[2]]; };
const action = (label, id, key = '') => [label, key, () => { editor.focus(); return editor.getAction(id).run(); }, null, id];
const trigger = (label, id, key) => [label, key, () => { editor.focus(); editor.trigger('menu', id, null); }];
const toggle = (label, key, get, set) => [label, key, () => { set(); applyLook(); drawPreview(); saveSession(); }, get];

async function paste() {
  editor.focus();
  try { const text = await navigator.clipboard.readText(); editor.trigger('menu', 'paste', { text }); }
  catch { say('Use Ctrl+V to paste'); }
}
const clip = (label, key, command) => [label, key, () => { editor.focus(); if (!document.execCommand(command)) say(`Use ${key}`); }];
async function copyText(text) { await navigator.clipboard.writeText(text); say(`Copied ${text}`); }
async function closeMany(list) {
  for (const id of list.map(t => t.id)) {
    await closeTab(id);
    // Stop if the person chose to keep a tab open.
    if (tabs.some(t => t.id === id)) break;
  }
}
function toggleReadOnly() {
  const t = current();
  t.readOnly = !t.readOnly;
  applyReadOnly();
}
const applyReadOnly = () => editor?.updateOptions({ readOnly: !!current()?.readOnly });
function step(offset) { const i = tabs.findIndex(t => t.id === active); select(tabs[(i + offset + tabs.length) % tabs.length].id); }
const showShortcuts = () => palette(commands.filter(c => c[1]).map(([label, hint, run]) => ({ label, hint, run })), 'Keyboard shortcuts');
const about = () => dialog.message('Oxipad 0.1.0\nA code editor with a Rust backend and the Monaco editor.', { title: 'About Oxipad' });

const MENUS = () => [
  ['File', [
    named('New file'), named('Open file…'), named('Open folder…'),
    { label: 'Open recent', items: () => recent.length ? recent.map(p => [p, '', () => openPath(p)]) : [['No recent files', '', () => {}]] },
    named('Reload file from disk'), '-',
    named('Save'), named('Save as…'), named('Save all'), '-',
    named('Close tab'),
    ['Close all other tabs', '', () => closeMany(tabs.filter(t => t.id !== active))],
    ['Close all tabs', '', () => closeMany([...tabs])], '-',
    ['Copy full path', '', () => current().path ? copyText(current().path) : say('This file has not been saved yet')],
    ['Copy file name', '', () => copyText(title(current()))], '-',
    ['Exit', 'Ctrl+Q', () => getCurrentWindow().close()],
  ]],
  ['Edit', [
    trigger('Undo', 'undo', 'Ctrl+Z'), trigger('Redo', 'redo', 'Ctrl+Y'), '-',
    clip('Cut', 'Ctrl+X', 'cut'), clip('Copy', 'Ctrl+C', 'copy'), ['Paste', 'Ctrl+V', paste],
    trigger('Select all', 'editor.action.selectAll', 'Ctrl+A'), '-',
    { label: 'Line operations', items: [
      action('Duplicate line', 'editor.action.copyLinesDownAction', 'Shift+Alt+Down'), action('Delete line', 'editor.action.deleteLines', 'Ctrl+Shift+K'),
      action('Move line up', 'editor.action.moveLinesUpAction', 'Alt+Up'), action('Move line down', 'editor.action.moveLinesDownAction', 'Alt+Down'),
      action('Join lines', 'editor.action.joinLines'), '-',
      action('Sort lines ascending', 'editor.action.sortLinesAscending'), action('Sort lines descending', 'editor.action.sortLinesDescending'),
      action('Remove duplicate lines', 'editor.action.removeDuplicateLines'),
    ] },
    { label: 'Convert case', items: [
      action('UPPERCASE', 'editor.action.transformToUppercase'), action('lowercase', 'editor.action.transformToLowercase'), action('Title Case', 'editor.action.transformToTitlecase'),
    ] },
    { label: 'Indentation and blanks', items: [
      action('Increase indent', 'editor.action.indentLines', 'Ctrl+]'), action('Decrease indent', 'editor.action.outdentLines', 'Ctrl+['),
      action('Trim trailing spaces', 'editor.action.trimTrailingWhitespace'),
      action('Convert indentation to spaces', 'editor.action.indentationToSpaces'), action('Convert indentation to tabs', 'editor.action.indentationToTabs'),
    ] },
    action('Toggle line comment', 'editor.action.commentLine', 'Ctrl+/'), action('Toggle block comment', 'editor.action.blockComment', 'Shift+Alt+A'), '-',
    named('Format document'),
    ['Read-only', '', toggleReadOnly, () => !!current()?.readOnly],
  ]],
  ['Search', [
    named('Find'), action('Find next', 'editor.action.nextMatchFindAction', 'F3'), action('Find previous', 'editor.action.previousMatchFindAction', 'Shift+F3'),
    named('Replace'), named('Search in folder'), '-',
    named('Go to line…'), named('Go to file…'), action('Go to matching bracket', 'editor.action.jumpToBracket', 'Ctrl+Shift+\\'),
  ]],
  ['View', [
    named('Toggle sidebar'), named('Toggle terminal'), '-',
    toggle('Word wrap', 'Alt+Z', () => wrap, () => { wrap = !wrap; }),
    toggle('Minimap', '', () => minimap, () => { minimap = !minimap; }),
    toggle('Line numbers', '', () => numbers, () => { numbers = !numbers; }),
    toggle('Show spaces and tabs', '', () => whitespace, () => { whitespace = !whitespace; }), '-',
    { label: 'Zoom', items: [action('Zoom in', 'editor.action.fontZoomIn', 'Ctrl+='), action('Zoom out', 'editor.action.fontZoomOut', 'Ctrl+-'), action('Reset zoom', 'editor.action.fontZoomReset', 'Ctrl+0')] },
    action('Fold all', 'editor.foldAll'), action('Unfold all', 'editor.unfoldAll'), '-',
    ['Full screen', 'F11', async () => { const w = getCurrentWindow(); await w.setFullscreen(!await w.isFullscreen()); }],
  ]],
  ['Preview', [
    ['Show preview (Markdown / JSON / YAML / Mermaid)', 'Ctrl+Shift+V', togglePreview, () => !$('preview').hidden],
    ['Split view', 'Ctrl+\\', toggleSplit, () => !!splitEditor],
  ]],
  ['Compare', [
    named('Compare with saved file'), named('Compare with another file…'), ['Compare with last commit', 'Ctrl+Shift+G', compareHead], '-',
    ['Close comparison', 'Esc', closeDiff],
  ]],
  ['Git', [
    named('Git: show changes'), named('Git: compare with last commit'),
  ]],
  ['Encoding', [
    ...[...$('encoding').options].map(o => [`Save as ${o.text}`, '', () => { $('encoding').value = o.text; $('encoding').onchange({ target: $('encoding') }); }, () => current()?.encoding === o.text]), '-',
    ...[['LF', 'Unix line endings (LF)'], ['CRLF', 'Windows line endings (CRLF)']].map(([v, label]) => [label, '', () => { current().model.pushEOL(v === 'CRLF' ? 1 : 0); drawStatus(); }, () => current()?.model.getEOL() === (v === 'CRLF' ? '\r\n' : '\n')]),
  ]],
  ['Language', languageGroups()],
  ['Settings', [
    toggle('Follow system theme', '', () => mode === 'system', () => { mode = 'system'; }),
    toggle('Dark theme', '', () => mode === 'dark', () => { mode = 'dark'; }),
    toggle('Light theme', '', () => mode === 'light', () => { mode = 'light'; }), '-',
    { label: 'Tab width', items: [2, 4, 8].map(n => [`${n} spaces`, '', () => current().model.updateOptions({ tabSize: n, indentSize: n }), () => current()?.model.getOptions().tabSize === n]) },
  ]],
  ['Tools', [
    ['Command palette…', 'Ctrl+Shift+P', commandPalette], named('Toggle terminal'),
  ]],
  ['Window', () => [
    ['Next tab', 'Ctrl+Tab', () => step(1)], ['Previous tab', 'Ctrl+Shift+Tab', () => step(-1)], '-',
    ...tabs.map(t => [`${dirty(t) ? '● ' : ''}${t.path || t.name}`, '', () => select(t.id), () => t.id === active]),
  ]],
  ['Help', [['Keyboard shortcuts', 'F1', showShortcuts], ['About Oxipad', '', about]]],
];

// Languages grouped by first letter, as Notepad++ does.
function languageGroups() {
  return () => {
    const groups = {};
    for (const id of monaco.languages.getLanguages().map(l => l.id).sort()) (groups[id[0].toUpperCase()] ||= []).push(id);
    return Object.entries(groups).map(([letter, ids]) => ({ label: letter, items: ids.map(id => [id, '', () => {
      monaco.editor.setModelLanguage(current().model, id); drawStatus(); drawPreview(); saveSession();
    }, () => current()?.model.getLanguageId() === id]) }));
  };
}

// ---- drawing and keyboard ----
let openName = null;
const bar = $('menubar');
const resolve = items => typeof items === 'function' ? items() : items;

function list(items) {
  const box = el('div', { className: 'menu', role: 'menu' });
  for (const item of resolve(items)) {
    if (item === '-') { box.append(el('hr')); continue; }
    if (!Array.isArray(item)) {
      const row = el('button', { className: 'row sub', role: 'menuitem' }, el('span'), el('span', { textContent: item.label }), el('small', { textContent: '▸' }));
      const wrapper = el('div', { className: 'submenu' }, row);
      const show = () => {
        for (const s of box.querySelectorAll(':scope > .submenu > .menu')) s.remove();
        const child = list(item.items);
        wrapper.append(child);
        const at = row.getBoundingClientRect();
        child.style.left = `${at.right + child.offsetWidth > innerWidth ? Math.max(0, at.left - child.offsetWidth) : at.right}px`;
        child.style.top = `${Math.max(0, Math.min(at.top, innerHeight - child.offsetHeight - 4))}px`;
      };
      row.onmouseenter = row.onclick = show;
      row.open = () => { show(); wrapper.querySelector(':scope > .menu button')?.focus(); };
      box.append(wrapper);
      continue;
    }
    const [label, key, run, checked] = item;
    const row = el('button', { className: 'row', role: checked ? 'menuitemcheckbox' : 'menuitem' },
      el('span', { textContent: checked?.() ? '✓' : '' }), el('span', { textContent: label }), el('small', { textContent: key }));
    if (checked) row.setAttribute('aria-checked', !!checked());
    row.onmouseenter = () => { for (const s of box.querySelectorAll(':scope > .submenu > .menu')) s.remove(); };
    row.onclick = () => { closeMenu(); guard(run)(); };
    box.append(row);
  }
  return box;
}
function closeMenu() {
  openName = null;
  bar.querySelector(':scope > div > .menu')?.remove();
  for (const b of bar.querySelectorAll('.top')) b.setAttribute('aria-expanded', 'false');
}
function openMenu(name, focus) {
  if (!editor || !current()) return;
  closeMenu();
  const [, items] = MENUS().find(m => m[0] === name);
  const holder = [...bar.children].find(c => c.dataset.name === name);
  openName = name;
  holder.firstChild.setAttribute('aria-expanded', 'true');
  const box = list(items);
  holder.append(box);
  const at = holder.getBoundingClientRect();
  box.style.left = `${Math.max(0, Math.min(at.left, innerWidth - box.offsetWidth))}px`;
  box.style.top = `${at.bottom}px`;
  if (focus) box.querySelector('button')?.focus();
}
const NAMES = ['File', 'Edit', 'Search', 'View', 'Preview', 'Compare', 'Git', 'Encoding', 'Language', 'Settings', 'Tools', 'Window', 'Help'];
const MNEMONIC = { F: 'File', E: 'Edit', S: 'Search', V: 'View', I: 'Preview', M: 'Compare', G: 'Git', N: 'Encoding', L: 'Language', T: 'Settings', O: 'Tools', W: 'Window', H: 'Help' };
bar.append(...NAMES.map(name => {
  const button = el('button', { className: 'top', textContent: name, title: `Alt+${Object.keys(MNEMONIC).find(k => MNEMONIC[k] === name)}` });
  button.setAttribute('aria-haspopup', 'menu');
  button.onclick = () => openName === name ? closeMenu() : openMenu(name);
  button.onmouseenter = () => { if (openName && openName !== name) openMenu(name); };
  const holder = el('div', {}, button);
  holder.dataset.name = name;
  return holder;
}));
addEventListener('pointerdown', e => { if (openName && !bar.contains(e.target)) closeMenu(); }, true);
addEventListener('blur', closeMenu);
addEventListener('keydown', e => {
  if ($('palette').open) return;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const letter = e.altKey && !e.ctrlKey && !e.shiftKey && /^Key[A-Z]$/.test(e.code) && e.code.slice(3);
  if (MNEMONIC[letter] && !$('terminal').contains(e.target)) { stop(); return openMenu(MNEMONIC[letter], true); }
  if (!openName) {
    if (e.key === 'F1') { stop(); showShortcuts(); }
    if (e.key === 'F11') { stop(); guard(MENUS()[3][1].at(-1)[2])(); }
    if (e.ctrlKey && !e.shiftKey && e.code === 'KeyQ' && !$('terminal').contains(e.target)) { stop(); getCurrentWindow().close(); }
    return;
  }
  stop();
  const focused = document.activeElement, box = focused.closest?.('.menu') || bar.querySelector(':scope > div > .menu');
  const rows = [...box.querySelectorAll(':scope > button, :scope > .submenu > button')], i = rows.indexOf(focused);
  const move = n => openMenu(NAMES[(NAMES.indexOf(openName) + n + NAMES.length) % NAMES.length], true);
  if (e.key === 'Escape') { closeMenu(); editor.focus(); }
  else if (e.key === 'ArrowDown') rows[(i + 1) % rows.length].focus();
  else if (e.key === 'ArrowUp') rows[(i <= 0 ? rows.length : i) - 1].focus();
  else if (e.key === 'ArrowRight') { if (focused.open) focused.open(); else move(1); }
  else if (e.key === 'ArrowLeft') {
    const parent = box.parentElement;
    if (parent.classList.contains('submenu')) { box.remove(); parent.firstChild.focus(); } else move(-1);
  } else if (e.key === 'Enter' || e.key === ' ') { if (focused.open) focused.open(); else focused.click?.(); }
}, true);
