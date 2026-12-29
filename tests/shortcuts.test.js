import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  GLOBAL_SHORTCUTS,
  formatShortcut,
  shortcutLabel,
  matchGlobalShortcut
} from '../public/shortcuts.js';

function keyEvent(overrides = {}) {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    target: { isContentEditable: false, closest: () => null },
    ...overrides
  };
}

test('Every global shortcut requires a modifier key and has a unique chord', () => {
  assert(GLOBAL_SHORTCUTS.length >= 13);
  const seen = new Set();
  for (const spec of GLOBAL_SHORTCUTS) {
    assert(spec.mod || spec.alt, `Shortcut "${spec.id}" must require Ctrl/Cmd or Alt`);
    const sig = `${spec.mod ? 'M' : '-'}${spec.alt ? 'A' : '-'}${spec.shift ? 'S' : '-'}:${spec.code}`;
    assert(!seen.has(sig), `Duplicate shortcut chord: ${sig}`);
    seen.add(sig);
  }
});

test('matchGlobalShortcut matches modifier chords and blocks bare keys or editable inputs', () => {
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'KeyK', key: 'k' }))?.id, 'commands');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'KeyF', key: 'f' }))?.id, 'find');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'Slash', key: '/' }))?.id, 'shortcuts');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'Backslash', key: '\\' }))?.id, 'toggle-library');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, shiftKey: true, code: 'Backslash', key: '|' }))?.id, 'toggle-outline');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyE', key: 'e' }))?.id, 'open-editor');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyF', key: 'f' }))?.id, 'toggle-focus');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyS', key: 's' }))?.id, 'toggle-star');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyB', key: 'b' }))?.id, 'toggle-bookmarks');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyP', key: 'p' }))?.id, 'toggle-type');
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyT', key: 't' }))?.id, 'toggle-theme');
  assert.equal(matchGlobalShortcut(keyEvent({ altKey: true, code: 'ArrowUp', key: 'ArrowUp' }))?.id, 'prev-chapter');
  assert.equal(matchGlobalShortcut(keyEvent({ altKey: true, code: 'ArrowDown', key: 'ArrowDown' }))?.id, 'next-chapter');

  // macOS Option chord produces a transformed event.key; physical code still matches.
  assert.equal(matchGlobalShortcut(keyEvent({ metaKey: true, altKey: true, code: 'KeyE', key: '´' }))?.id, 'open-editor');

  // Fallback on event.key when code is omitted.
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, key: 'k' }))?.id, 'commands');

  // Bare single keys must NEVER trigger global shortcuts.
  for (const bare of [
    { code: 'KeyE', key: 'e' },
    { code: 'KeyF', key: 'f' },
    { code: 'Slash', key: '/' },
    { code: 'Slash', key: '?', shiftKey: true },
    { code: 'BracketLeft', key: '[' },
    { code: 'ArrowUp', key: 'ArrowUp' }
  ]) {
    assert.equal(matchGlobalShortcut(keyEvent(bare)), null);
  }

  // Extra unexpected modifiers must not match.
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, shiftKey: true, code: 'KeyK', key: 'K' })), null);
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyE', key: 'E' })), null);

  // Guard editable controls, IME composition and already-handled events.
  const editableTarget = { isContentEditable: false, closest: selector => selector.includes('input') ? {} : null };
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'KeyK', target: editableTarget })), null);
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, altKey: true, code: 'KeyE', target: { isContentEditable: true } })), null);
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'KeyK', isComposing: true })), null);
  assert.equal(matchGlobalShortcut(keyEvent({ ctrlKey: true, code: 'KeyK', defaultPrevented: true })), null);
});

test('formatShortcut and shortcutLabel render Windows/Linux and macOS labels', () => {
  assert.equal(shortcutLabel('shortcuts', false), 'Ctrl+/');
  assert.equal(shortcutLabel('shortcuts', true), '⌘/');
  assert.equal(shortcutLabel('open-editor', false), 'Ctrl+Alt+E');
  assert.equal(shortcutLabel('open-editor', true), '⌘⌥E');
  assert.equal(shortcutLabel('toggle-outline', false), 'Ctrl+Shift+\\');
  assert.equal(shortcutLabel('toggle-outline', true), '⌘⇧\\');
  assert.equal(shortcutLabel('prev-chapter', false), 'Alt+↑');
  assert.equal(shortcutLabel('prev-chapter', true), '⌥↑');
  assert.equal(formatShortcut(null), '');
  assert.equal(shortcutLabel('non-existent'), '');
});

test('Toolbar and sidebar footer icons are distinct with no sliders/copy/folderOpen collisions', async () => {
  const [workspace, panel, scan, backup, tools] = await Promise.all([
    fs.readFile(new URL('../public/workspace.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../public/reading-panel.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../public/scan.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../public/learning-backup.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../public/reader-tools.js', import.meta.url), 'utf8')
  ]);

  assert.match(workspace, /\$\('#type-button'\)\.append\(svgIcon\('typography'\)\)/);
  assert.doesNotMatch(workspace, /#type-button.*sliders/);

  assert.match(panel, /\$\('#mark-options'\)\.append\(svgIcon\('eye'\)\)/);
  assert.doesNotMatch(panel, /#mark-options.*sliders/);

  assert.match(scan, /open\.append\(svgIcon\('scan'\)\)/);
  assert.doesNotMatch(scan, /open\.append\(svgIcon\('folderOpen'\)\)/);

  assert.match(backup, /button\.prepend\(svgIcon\('archive'\)\)/);
  assert.doesNotMatch(backup, /button\.prepend\(svgIcon\('copy'\)\)/);

  assert.match(tools, /'#appearance':\s*'palette'/);
  assert.match(tools, /\$\('#focus-settings'\)\.append\(svgIcon\('palette'\)\)/);
  assert.doesNotMatch(tools, /sliders/);
});

test('All public ES modules pass Node syntax checks', async () => {
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const entries = (await fs.readdir(publicDir)).filter(name => name.endsWith('.js')).sort();
  assert(entries.length > 0);
  for (const name of entries) {
    execFileSync(process.execPath, ['--check', path.join(publicDir, name)], { stdio: 'pipe' });
  }
});
