import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const APP_ID = 'markdown-reader';
export const DEFAULT_PORT = 4318;
export const EXAMPLES_PORT = 4328;
const OPEN_MODES = new Set(['browser', 'app', 'none']);

const EDITOR_PRESETS = Object.freeze({
  vscode: Object.freeze({
    preset: 'vscode',
    label: 'VS Code',
    supportsLine: true,
    args: ['-g', '{file}:{line}:{column}'],
    argsWithoutLine: ['{file}']
  }),
  cursor: Object.freeze({
    preset: 'cursor',
    label: 'Cursor',
    supportsLine: true,
    args: ['-g', '{file}:{line}:{column}'],
    argsWithoutLine: ['{file}']
  }),
  zed: Object.freeze({
    preset: 'zed',
    label: 'Zed',
    supportsLine: true,
    args: ['{file}:{line}:{column}'],
    argsWithoutLine: ['{file}']
  }),
  sublime: Object.freeze({
    preset: 'sublime',
    label: 'Sublime Text',
    supportsLine: true,
    args: ['{file}:{line}:{column}'],
    argsWithoutLine: ['{file}']
  }),
  'notepad++': Object.freeze({
    preset: 'notepad++',
    label: 'Notepad++',
    supportsLine: true,
    args: ['-n{line}', '-c{column}', '{file}'],
    argsWithoutLine: ['{file}']
  }),
  typora: Object.freeze({
    preset: 'typora',
    label: 'Typora',
    supportsLine: false,
    args: ['{file}'],
    argsWithoutLine: ['{file}']
  }),
  obsidian: Object.freeze({
    preset: 'obsidian',
    label: 'Obsidian',
    supportsLine: false,
    args: ['{file}'],
    argsWithoutLine: ['{file}']
  }),
  system: Object.freeze({
    preset: 'system',
    label: '系统默认应用',
    supportsLine: false,
    args: ['{file}'],
    argsWithoutLine: ['{file}']
  })
});

const EDITOR_ALIASES = Object.freeze({
  vscode: 'vscode',
  code: 'vscode',
  cursor: 'cursor',
  zed: 'zed',
  sublime: 'sublime',
  subl: 'sublime',
  sublime_text: 'sublime',
  'notepad++': 'notepad++',
  typora: 'typora',
  obsidian: 'obsidian',
  system: 'system'
});

const KNOWN_BINARY_PRESETS = Object.freeze({
  code: 'vscode',
  cursor: 'cursor',
  zed: 'zed',
  subl: 'sublime',
  sublime_text: 'sublime',
  'notepad++': 'notepad++',
  typora: 'typora'
});

export const DISABLED_EDITOR_CONFIG = Object.freeze({
  enabled: false,
  preset: null,
  label: '',
  supportsLine: false,
  command: null,
  args: [],
  argsWithoutLine: null
});

export function defaultConfigDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APP_ID);
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_ID);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_ID);
}

export function defaultConfigPath(platform = process.platform, env = process.env, home = os.homedir()) {
  return path.join(defaultConfigDir(platform, env, home), 'config.json');
}

export function defaultExternalDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APP_ID, 'data');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_ID, 'data');
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), APP_ID, 'data');
}

function expandHome(input, home = os.homedir()) {
  if (input === '~') return home;
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(home, input.slice(2));
  return input;
}

function resolvePathValue(value, baseDir, home = os.homedir()) {
  const expanded = expandHome(value.trim(), home);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded);
}

function resolveEditorCommandPath(rawCommand, baseDir, home, platform) {
  const trimmed = rawCommand.trim();
  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\');
  if (platform === 'win32' && isWinAbs) return path.win32.normalize(trimmed);
  if (trimmed.startsWith('~') || trimmed.includes('/') || trimmed.includes('\\') || path.isAbsolute(trimmed)) {
    return resolvePathValue(trimmed, baseDir, home);
  }
  return trimmed;
}

function editorBaseName(command) {
  return path.posix.basename(String(command).replaceAll('\\', '/')).replace(/\.(?:exe|app)$/i, '').toLowerCase();
}

function validateEditorArgs(args, fieldName, sourceLabel) {
  if (!Array.isArray(args) || args.length === 0) {
    throw new Error(`${sourceLabel}中的 ${fieldName} 必须是非空字符串数组`);
  }
  for (const item of args) {
    if (typeof item !== 'string' || item.includes('\0')) {
      throw new Error(`${sourceLabel}中的 ${fieldName} 只能包含有效字符串`);
    }
  }
  if (!args.some(item => item.includes('{file}'))) {
    throw new Error(`${sourceLabel}中的 ${fieldName} 必须包含 {file} 占位符`);
  }
  return [...args];
}

export function normalizeEditorConfig(
  raw,
  { baseDir = process.cwd(), home = os.homedir(), platform = process.platform, sourceLabel = 'editor 配置' } = {}
) {
  if (raw === undefined || raw === null) return { ...DISABLED_EDITOR_CONFIG, args: [] };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') {
      return { ...DISABLED_EDITOR_CONFIG, args: [] };
    }
    if (/[\0\r\n]/.test(trimmed)) {
      throw new Error(`${sourceLabel}不能包含换行符或空字符`);
    }
    const presetKey = EDITOR_ALIASES[trimmed.toLowerCase()];
    if (presetKey) {
      const preset = EDITOR_PRESETS[presetKey];
      return {
        enabled: true,
        preset: preset.preset,
        label: preset.label,
        supportsLine: preset.supportsLine,
        command: null,
        args: [...preset.args],
        argsWithoutLine: [...preset.argsWithoutLine]
      };
    }
    if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(trimmed)) {
      throw new Error(`${sourceLabel}不支持直接指定 .cmd 或 .bat 脚本，请改用预设名（如 vscode、cursor）或填写实际 .exe 可执行文件路径`);
    }
    const command = resolveEditorCommandPath(trimmed, baseDir, home, platform);
    const baseName = editorBaseName(command);
    const knownKey = KNOWN_BINARY_PRESETS[baseName];
    if (knownKey) {
      const preset = EDITOR_PRESETS[knownKey];
      return {
        enabled: true,
        preset: null,
        label: preset.label,
        supportsLine: preset.supportsLine,
        command,
        args: [...preset.args],
        argsWithoutLine: [...preset.argsWithoutLine]
      };
    }
    return {
      enabled: true,
      preset: null,
      label: (baseName || trimmed).slice(0, 32),
      supportsLine: false,
      command,
      args: ['{file}'],
      argsWithoutLine: ['{file}']
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${sourceLabel}必须是预设名称、可执行文件路径、JSON 对象或 "none"`);
  }
  if (typeof raw.command !== 'string' || !raw.command.trim() || /[\0\r\n]/.test(raw.command)) {
    throw new Error(`${sourceLabel}中的 command 必须是不含控制字符的非空字符串`);
  }
  const commandRaw = raw.command.trim();
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(commandRaw)) {
    throw new Error(`${sourceLabel}中的 command 不支持直接指定 .cmd 或 .bat 脚本，请填写实际 .exe 可执行文件路径`);
  }
  const command = resolveEditorCommandPath(commandRaw, baseDir, home, platform);
  const args = raw.args === undefined
    ? ['{file}']
    : validateEditorArgs(raw.args, 'args', sourceLabel);
  const argsWithoutLine = raw.argsWithoutLine === undefined || raw.argsWithoutLine === null
    ? null
    : validateEditorArgs(raw.argsWithoutLine, 'argsWithoutLine', sourceLabel);
  let label;
  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string') {
      throw new Error(`${sourceLabel}中的 label 必须是字符串`);
    }
    const trimmedLabel = raw.label.trim();
    if (trimmedLabel.length < 1 || trimmedLabel.length > 32) {
      throw new Error(`${sourceLabel}中的 label 长度必须为 1–32 个字符`);
    }
    label = trimmedLabel;
  } else {
    label = (editorBaseName(command) || commandRaw).slice(0, 32);
  }
  return {
    enabled: true,
    preset: null,
    label,
    supportsLine: args.some(item => item.includes('{line}')),
    command,
    args,
    argsWithoutLine
  };
}

function parsePort(value, label) {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+$/.test(text)) throw new Error(`${label}必须是 1–65535 的整数`);
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label}必须是 1–65535 的整数`);
  }
  return port;
}

function parseOpenMode(value, label) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (!OPEN_MODES.has(mode)) {
    throw new Error(`${label}无效，可选值：browser、app、none`);
  }
  return mode;
}

export function parseCliArgs(argv = []) {
  const args = {
    examples: false,
    open: false,
    noOpen: false,
    openMode: undefined,
    background: false,
    help: false,
    port: undefined,
    dataDir: undefined,
    config: undefined,
    editor: undefined,
    addRoots: []
  };

  const readValue = (index, raw, name) => {
    const eq = raw.indexOf('=');
    if (eq !== -1) return { value: raw.slice(eq + 1), nextIndex: index };
    if (index + 1 >= argv.length) throw new Error(`参数 ${name} 缺少取值`);
    return { value: argv[index + 1], nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      for (let j = i + 1; j < argv.length; j++) args.addRoots.push(argv[j]);
      break;
    }
    if (token === '--examples') args.examples = true;
    else if (token === '--open') args.open = true;
    else if (token === '--no-open') args.noOpen = true;
    else if (token === '--app') { args.openMode = 'app'; args.open = true; }
    else if (token === '--browser') args.openMode = 'browser';
    else if (token === '--background' || token === '-d') args.background = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else if (token === '--port' || token.startsWith('--port=')) {
      const { value, nextIndex } = readValue(i, token, '--port');
      args.port = parsePort(value, '参数 --port ');
      i = nextIndex;
    } else if (token === '--data-dir' || token.startsWith('--data-dir=')) {
      const { value, nextIndex } = readValue(i, token, '--data-dir');
      if (!value.trim()) throw new Error('参数 --data-dir 不能为空');
      args.dataDir = value;
      i = nextIndex;
    } else if (token === '--config' || token.startsWith('--config=')) {
      const { value, nextIndex } = readValue(i, token, '--config');
      if (!value.trim()) throw new Error('参数 --config 不能为空');
      args.config = value;
      i = nextIndex;
    } else if (token === '--editor' || token.startsWith('--editor=')) {
      const { value, nextIndex } = readValue(i, token, '--editor');
      if (!value.trim()) throw new Error('参数 --editor 不能为空');
      args.editor = value.trim();
      i = nextIndex;
    } else if (token === '--add-root' || token.startsWith('--add-root=')) {
      const { value, nextIndex } = readValue(i, token, '--add-root');
      if (!value.trim()) throw new Error('参数 --add-root 不能为空');
      args.addRoots.push(value);
      i = nextIndex;
    } else if (token.startsWith('-')) {
      throw new Error(`未知参数：${token}`);
    } else if (token.trim()) {
      args.addRoots.push(token);
    }
  }
  return args;
}

export function loadConfigFile(filePath, { required = false, home = os.homedir(), platform = process.platform } = {}) {
  const resolved = path.resolve(expandHome(filePath, home));
  let raw;
  try {
    raw = fsSync.readFileSync(resolved, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' && !required) return null;
    if (error.code === 'ENOENT') throw new Error(`配置文件不存在：${resolved}`);
    throw new Error(`无法读取配置文件 ${resolved}：${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`配置文件 JSON 格式错误（${resolved}）：${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`配置文件内容必须是 JSON 对象：${resolved}`);
  }
  const config = {};
  if (parsed.port !== undefined) config.port = parsePort(parsed.port, `配置文件 ${resolved} 中的 port `);
  if (parsed.dataDir !== undefined) {
    if (typeof parsed.dataDir !== 'string' || !parsed.dataDir.trim()) {
      throw new Error(`配置文件 ${resolved} 中的 dataDir 必须是非空字符串`);
    }
    config.dataDir = resolvePathValue(parsed.dataDir, path.dirname(resolved), home);
  }
  if (parsed.openMode !== undefined) {
    config.openMode = parseOpenMode(parsed.openMode, `配置文件 ${resolved} 中的 openMode `);
  }
  if (parsed.editor !== undefined) {
    config.editor = normalizeEditorConfig(parsed.editor, {
      baseDir: path.dirname(resolved),
      home,
      platform,
      sourceLabel: `配置文件 ${resolved} 中的 editor `
    });
    config.hasEditor = true;
  }
  return { path: resolved, config };
}

export function resolveRuntimeConfig({
  appDir,
  argv = [],
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  cwd = process.cwd(),
  existsSync = fsSync.existsSync
} = {}) {
  const args = parseCliArgs(argv);
  const explicitConfig = args.config ?? (env.READER_CONFIG?.trim() ? env.READER_CONFIG.trim() : undefined);
  const loadedFiles = [];

  if (explicitConfig) {
    const resolvedConfig = resolvePathValue(explicitConfig, cwd, home);
    loadedFiles.push(loadConfigFile(resolvedConfig, { required: true, home, platform }));
  } else {
    const userFile = loadConfigFile(defaultConfigPath(platform, env, home), { required: false, home, platform });
    if (userFile) loadedFiles.push(userFile);
    const portableFile = loadConfigFile(path.join(appDir, 'reader.config.json'), { required: false, home, platform });
    if (portableFile) loadedFiles.push(portableFile);
  }

  const fileConfig = Object.assign({}, ...loadedFiles.map(entry => entry.config));
  const configPath = loadedFiles.length ? loadedFiles.at(-1).path : null;

  const envPort = env.READER_PORT?.trim() ? parsePort(env.READER_PORT, '环境变量 READER_PORT ') : undefined;
  const envDataDir = env.READER_DATA_DIR?.trim() ? resolvePathValue(env.READER_DATA_DIR, cwd, home) : undefined;
  const envOpenMode = env.READER_OPEN_MODE?.trim() ? parseOpenMode(env.READER_OPEN_MODE, '环境变量 READER_OPEN_MODE ') : undefined;
  const envEditorRaw = env.READER_EDITOR !== undefined && env.READER_EDITOR.trim() !== '' ? env.READER_EDITOR.trim() : undefined;

  const port = args.examples
    ? (args.port ?? EXAMPLES_PORT)
    : (args.port ?? envPort ?? fileConfig.port ?? DEFAULT_PORT);

  let dataDir;
  let dataDirSource;
  if (args.examples) {
    dataDir = path.join(appDir, '.reader-examples');
    dataDirSource = 'examples';
  } else if (args.dataDir !== undefined) {
    dataDir = resolvePathValue(args.dataDir, cwd, home);
    dataDirSource = 'cli';
  } else if (envDataDir !== undefined) {
    dataDir = envDataDir;
    dataDirSource = 'env';
  } else if (fileConfig.dataDir !== undefined) {
    dataDir = fileConfig.dataDir;
    dataDirSource = 'config';
  } else {
    const legacyDir = path.join(appDir, '.reader-data');
    if (existsSync(path.join(legacyDir, 'state.json'))) {
      dataDir = legacyDir;
      dataDirSource = 'legacy-local';
    } else {
      dataDir = defaultExternalDataDir(platform, env, home);
      dataDirSource = 'user-external';
    }
  }

  let editor;
  let editorSource;
  if (args.editor !== undefined) {
    editor = normalizeEditorConfig(args.editor, { baseDir: cwd, home, platform, sourceLabel: '参数 --editor ' });
    editorSource = 'cli';
  } else if (envEditorRaw !== undefined) {
    editor = normalizeEditorConfig(envEditorRaw, { baseDir: cwd, home, platform, sourceLabel: '环境变量 READER_EDITOR ' });
    editorSource = 'env';
  } else if (fileConfig.hasEditor) {
    editor = fileConfig.editor;
    editorSource = 'config';
  } else {
    editor = { ...DISABLED_EDITOR_CONFIG, args: [] };
    editorSource = 'default';
  }

  let openMode = args.openMode ?? envOpenMode ?? fileConfig.openMode ?? 'browser';
  let shouldOpen = false;
  if (args.noOpen) {
    shouldOpen = false;
  } else if (args.open) {
    shouldOpen = true;
    if (openMode === 'none') openMode = 'browser';
  } else if (args.background && openMode !== 'none') {
    shouldOpen = true;
  }

  const addRoots = args.addRoots.map(item => resolvePathValue(item, cwd, home));
  return {
    port,
    dataDir,
    dataDirSource,
    openMode,
    shouldOpen,
    editor,
    editorSource,
    examples: args.examples,
    background: args.background,
    help: args.help,
    addRoots,
    configPath,
    runtimeFile: path.join(dataDir, `runtime-${port}.json`),
    logFile: path.join(dataDir, `reader-${port}.log`)
  };
}

export async function initUserConfig({
  configPath,
  port = DEFAULT_PORT,
  dataDir,
  openMode = 'browser',
  editor,
  force = false,
  platform = process.platform,
  env = process.env,
  home = os.homedir()
} = {}) {
  const target = path.resolve(expandHome(configPath || defaultConfigPath(platform, env, home), home));
  if (!force && fsSync.existsSync(target)) {
    throw new Error(`配置文件已存在：${target}（如需覆盖请添加 --force）`);
  }
  const validatedPort = parsePort(port, 'port ');
  const validatedMode = parseOpenMode(openMode, 'openMode ');
  const resolvedDataDir = dataDir
    ? resolvePathValue(dataDir, path.dirname(target), home)
    : defaultExternalDataDir(platform, env, home);
  const payload = {
    port: validatedPort,
    dataDir: resolvedDataDir,
    openMode: validatedMode
  };
  if (editor !== undefined) {
    normalizeEditorConfig(editor, { baseDir: path.dirname(target), home, platform, sourceLabel: 'editor ' });
    payload.editor = typeof editor === 'string' ? editor.trim() : editor;
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return { path: target, config: payload };
}
