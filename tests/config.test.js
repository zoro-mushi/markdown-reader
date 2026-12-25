import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  defaultConfigDir,
  defaultConfigPath,
  defaultExternalDataDir,
  initUserConfig,
  loadConfigFile,
  normalizeEditorConfig,
  parseCliArgs,
  resolveRuntimeConfig
} from '../lib/config.js';

test('Default config and external data directories follow platform conventions', () => {
  assert.equal(
    defaultConfigDir('win32', { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' }, 'C:\\Users\\Alice'),
    path.join('C:\\Users\\Alice\\AppData\\Local', 'markdown-reader')
  );
  assert.equal(
    defaultExternalDataDir('win32', {}, 'C:\\Users\\Alice'),
    path.join('C:\\Users\\Alice', 'AppData', 'Local', 'markdown-reader', 'data')
  );
  assert.equal(
    defaultConfigPath('darwin', {}, '/Users/alice'),
    path.join('/Users/alice', 'Library', 'Application Support', 'markdown-reader', 'config.json')
  );
  assert.equal(
    defaultExternalDataDir('darwin', {}, '/Users/alice'),
    path.join('/Users/alice', 'Library', 'Application Support', 'markdown-reader', 'data')
  );
  assert.equal(
    defaultConfigDir('linux', { XDG_CONFIG_HOME: '/tmp/xdg-cfg' }, '/home/alice'),
    path.join('/tmp/xdg-cfg', 'markdown-reader')
  );
  assert.equal(
    defaultExternalDataDir('linux', { XDG_DATA_HOME: '/tmp/xdg-data' }, '/home/alice'),
    path.join('/tmp/xdg-data', 'markdown-reader', 'data')
  );
});

test('resolveRuntimeConfig enforces CLI > env > portable > user > defaults precedence', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-config-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const appDir = path.join(root, 'app');
  const home = path.join(root, 'home');
  const xdgConfig = path.join(root, 'xdg-config');
  const xdgData = path.join(root, 'xdg-data');
  await fs.mkdir(appDir, { recursive: true });

  const userCfgPath = defaultConfigPath('linux', { XDG_CONFIG_HOME: xdgConfig }, home);
  await fs.mkdir(path.dirname(userCfgPath), { recursive: true });
  await fs.writeFile(userCfgPath, JSON.stringify({ port: 5001, dataDir: '~/user-data', openMode: 'app' }));

  // User config applies when nothing higher is set
  const fromUser = resolveRuntimeConfig({
    appDir,
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData },
    home
  });
  assert.equal(fromUser.port, 5001);
  assert.equal(fromUser.dataDir, path.join(home, 'user-data'));
  assert.equal(fromUser.dataDirSource, 'config');
  assert.equal(fromUser.openMode, 'app');
  assert.equal(fromUser.configPath, userCfgPath);

  // Portable reader.config.json overrides user config; relative dataDir resolves from config file dir
  const portablePath = path.join(appDir, 'reader.config.json');
  await fs.writeFile(portablePath, JSON.stringify({ port: 5002, dataDir: './portable-data', openMode: 'none' }));
  const fromPortable = resolveRuntimeConfig({
    appDir,
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData },
    home
  });
  assert.equal(fromPortable.port, 5002);
  assert.equal(fromPortable.dataDir, path.join(appDir, 'portable-data'));
  assert.equal(fromPortable.openMode, 'none');
  assert.equal(fromPortable.configPath, portablePath);

  // Env overrides portable config
  const fromEnv = resolveRuntimeConfig({
    appDir,
    platform: 'linux',
    env: {
      XDG_CONFIG_HOME: xdgConfig,
      XDG_DATA_HOME: xdgData,
      READER_PORT: '5003',
      READER_DATA_DIR: path.join(root, 'env-data'),
      READER_OPEN_MODE: 'browser'
    },
    home
  });
  assert.equal(fromEnv.port, 5003);
  assert.equal(fromEnv.dataDir, path.join(root, 'env-data'));
  assert.equal(fromEnv.dataDirSource, 'env');
  assert.equal(fromEnv.openMode, 'browser');

  // CLI overrides env; positional args become addRoots
  const fromCli = resolveRuntimeConfig({
    appDir,
    argv: ['--port=5004', '--data-dir', './cli-data', '--app', '--add-root', './docs-a', './docs-b'],
    platform: 'linux',
    cwd: root,
    env: {
      XDG_CONFIG_HOME: xdgConfig,
      READER_PORT: '5003',
      READER_DATA_DIR: path.join(root, 'env-data'),
      READER_OPEN_MODE: 'browser'
    },
    home
  });
  assert.equal(fromCli.port, 5004);
  assert.equal(fromCli.dataDir, path.join(root, 'cli-data'));
  assert.equal(fromCli.dataDirSource, 'cli');
  assert.equal(fromCli.openMode, 'app');
  assert.equal(fromCli.shouldOpen, true);
  assert.deepEqual(fromCli.addRoots, [path.join(root, 'docs-a'), path.join(root, 'docs-b')]);

  // --open overrides openMode='none' to browser
  const forcedOpen = resolveRuntimeConfig({
    appDir,
    argv: ['--open'],
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig },
    home
  });
  assert.equal(forcedOpen.shouldOpen, true);
  assert.equal(forcedOpen.openMode, 'browser');
});

test('Legacy local .reader-data/state.json is preserved while clean installs use external dataDir', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-legacy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const appDir = path.join(root, 'app');
  const env = { XDG_CONFIG_HOME: path.join(root, 'cfg'), XDG_DATA_HOME: path.join(root, 'data') };
  await fs.mkdir(appDir, { recursive: true });

  const fresh = resolveRuntimeConfig({ appDir, platform: 'linux', env, home: root });
  assert.equal(fresh.dataDirSource, 'user-external');
  assert.equal(fresh.dataDir, path.join(env.XDG_DATA_HOME, 'markdown-reader', 'data'));

  const legacyDir = path.join(appDir, '.reader-data');
  await fs.mkdir(legacyDir, { recursive: true });
  await fs.writeFile(path.join(legacyDir, 'state.json'), '{}');
  const legacy = resolveRuntimeConfig({ appDir, platform: 'linux', env, home: root });
  assert.equal(legacy.dataDirSource, 'legacy-local');
  assert.equal(legacy.dataDir, legacyDir);

  const examples = resolveRuntimeConfig({ appDir, argv: ['--examples'], platform: 'linux', env, home: root });
  assert.equal(examples.port, 4328);
  assert.equal(examples.dataDirSource, 'examples');
  assert.equal(examples.dataDir, path.join(appDir, '.reader-examples'));
});

test('loadConfigFile validates fields and initUserConfig prevents accidental overwrite', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-cfgfile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cfgPath = path.join(root, 'nested', 'config.json');

  assert.equal(loadConfigFile(cfgPath, { required: false }), null);
  assert.throws(() => loadConfigFile(cfgPath, { required: true }), /不存在/);

  await initUserConfig({ configPath: cfgPath, port: 4400, dataDir: './my-data', openMode: 'app' });
  const loaded = loadConfigFile(cfgPath, { required: true });
  assert.equal(loaded.config.port, 4400);
  assert.equal(loaded.config.dataDir, path.join(path.dirname(cfgPath), 'my-data'));
  assert.equal(loaded.config.openMode, 'app');

  await assert.rejects(() => initUserConfig({ configPath: cfgPath }), /已存在/);
  await initUserConfig({ configPath: cfgPath, port: 4401, force: true });
  assert.equal(loadConfigFile(cfgPath, { required: true }).config.port, 4401);

  const badPath = path.join(root, 'bad.json');
  await fs.writeFile(badPath, '{not json');
  assert.throws(() => loadConfigFile(badPath, { required: true }), /JSON 格式错误/);
  await fs.writeFile(badPath, JSON.stringify({ port: 99999 }));
  assert.throws(() => loadConfigFile(badPath, { required: true }), /1–65535/);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /未知参数/);
});

test('normalizeEditorConfig and resolveRuntimeConfig handle opt-in defaults, precedence, presets and validation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-editor-cfg-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const appDir = path.join(root, 'app');
  const home = path.join(root, 'home');
  const xdgConfig = path.join(root, 'xdg-cfg');
  await fs.mkdir(appDir, { recursive: true });

  // Default disabled
  const def = resolveRuntimeConfig({ appDir, platform: 'linux', env: { XDG_CONFIG_HOME: xdgConfig }, home });
  assert.equal(def.editor.enabled, false);
  assert.equal(def.editorSource, 'default');

  // All built-in presets
  for (const [alias, expectedLabel, expectedLine] of [
    ['vscode', 'VS Code', true],
    ['CODE', 'VS Code', true],
    ['cursor', 'Cursor', true],
    ['zed', 'Zed', true],
    ['sublime', 'Sublime Text', true],
    ['subl', 'Sublime Text', true],
    ['notepad++', 'Notepad++', true],
    ['typora', 'Typora', false],
    ['obsidian', 'Obsidian', false],
    ['system', '系统默认应用', false]
  ]) {
    const cfg = normalizeEditorConfig(alias);
    assert.equal(cfg.enabled, true, alias);
    assert.equal(cfg.label, expectedLabel, alias);
    assert.equal(cfg.supportsLine, expectedLine, alias);
  }

  // Custom paths: known basename inherits line protocol, unknown falls back to doc-level
  const customWinCode = normalizeEditorConfig('C:\\Tools\\Code.exe', { platform: 'win32' });
  assert.equal(customWinCode.preset, null);
  assert.equal(customWinCode.label, 'VS Code');
  assert.equal(customWinCode.supportsLine, true);
  assert.equal(customWinCode.command, 'C:\\Tools\\Code.exe');

  const customUnknown = normalizeEditorConfig('/usr/local/bin/gedit', { platform: 'linux' });
  assert.equal(customUnknown.label, 'gedit');
  assert.equal(customUnknown.supportsLine, false);
  assert.deepEqual(customUnknown.args, ['{file}']);

  // Precedence: CLI > env > portable > user > default; "none" overrides lower layers
  const userCfgPath = defaultConfigPath('linux', { XDG_CONFIG_HOME: xdgConfig }, home);
  await fs.mkdir(path.dirname(userCfgPath), { recursive: true });
  await fs.writeFile(userCfgPath, JSON.stringify({ editor: 'typora' }));
  const fromUser = resolveRuntimeConfig({ appDir, platform: 'linux', env: { XDG_CONFIG_HOME: xdgConfig }, home });
  assert.equal(fromUser.editor.preset, 'typora');
  assert.equal(fromUser.editorSource, 'config');

  await fs.writeFile(path.join(appDir, 'reader.config.json'), JSON.stringify({
    editor: { label: 'Neovide', command: './bin/neovide', args: ['+{line}', '{file}'], argsWithoutLine: ['{file}'] }
  }));
  const fromPortable = resolveRuntimeConfig({ appDir, platform: 'linux', env: { XDG_CONFIG_HOME: xdgConfig }, home });
  assert.equal(fromPortable.editor.label, 'Neovide');
  assert.equal(fromPortable.editor.supportsLine, true);
  assert.equal(fromPortable.editor.command, path.join(appDir, 'bin', 'neovide'));

  const envDisabled = resolveRuntimeConfig({
    appDir,
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig, READER_EDITOR: 'none' },
    home
  });
  assert.equal(envDisabled.editor.enabled, false);
  assert.equal(envDisabled.editorSource, 'env');

  const cliOverride = resolveRuntimeConfig({
    appDir,
    argv: ['--editor=cursor'],
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig, READER_EDITOR: 'none' },
    home
  });
  assert.equal(cliOverride.editor.preset, 'cursor');
  assert.equal(cliOverride.editorSource, 'cli');

  const cliDisabled = resolveRuntimeConfig({
    appDir,
    argv: ['--editor', 'none'],
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgConfig, READER_EDITOR: 'vscode' },
    home
  });
  assert.equal(cliDisabled.editor.enabled, false);
  assert.equal(cliDisabled.editorSource, 'cli');

  // Validation rejections
  assert.throws(() => normalizeEditorConfig('C:\\VSCode\\bin\\code.cmd', { platform: 'win32' }), /\.cmd/);
  assert.throws(() => normalizeEditorConfig({ command: 'nvim', args: ['--no-file'] }), /\{file\}/);
  assert.throws(() => normalizeEditorConfig({ command: '' }), /command/);
  assert.throws(() => normalizeEditorConfig({ command: 'vim\nrm' }), /控制字符/);
  assert.throws(() => normalizeEditorConfig({ command: 'vim', args: ['{file}'], label: '   ' }), /label/);
  assert.throws(() => parseCliArgs(['--editor', '']), /--editor 不能为空/);

  // initUserConfig omits editor by default and includes it when explicitly provided
  const defaultInitPath = path.join(root, 'init-default.json');
  const createdDefault = await initUserConfig({ configPath: defaultInitPath });
  assert.equal('editor' in createdDefault.config, false);
  const editorInitPath = path.join(root, 'init-editor.json');
  const createdEditor = await initUserConfig({ configPath: editorInitPath, editor: 'vscode' });
  assert.equal(createdEditor.config.editor, 'vscode');
});
