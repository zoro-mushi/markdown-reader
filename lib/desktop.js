import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const windows = process.platform === 'win32';
export const canPickFolder = windows;
const picker = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  'Add-Type -AssemblyName System.Windows.Forms',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()',
  '$dialog.ShowNewFolderButton = $false',
  '$dialog.SelectedPath = [Environment]::GetFolderPath("MyDocuments")',
  'try { if ($dialog.ShowDialog() -eq "OK") { [Console]::Write($dialog.SelectedPath) } } finally { $dialog.Dispose() }'
].join('\n');

export async function pickFolder() {
  if (!windows) throw new Error('请手动输入文件夹路径');
  try {
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await run(executable, ['-NoProfile', '-STA', '-Command', picker], { windowsHide: true, timeout: 180000 });
    return stdout;
  } catch {
    throw new Error('未能打开选择窗口或已超时，请手动输入路径');
  }
}

export async function revealDocument(library, id) {
  const file = library.files.get(id);
  if (!file) throw new Error('未找到文档，请刷新文档库');
  const real = await library.allowedPath(file.path);
  const [command, args] = windows
    ? [path.join(process.env.SystemRoot, 'explorer.exe'), ['/select,', real]]
    : process.platform === 'darwin' ? ['open', ['-R', real]] : ['xdg-open', [path.dirname(real)]];
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: false, stdio: 'ignore' });
    child.once('error', () => reject(new Error('无法打开文件管理器，请复制路径')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

function findExecutableOnPath(names, env, existsSync, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const delimiter = platform === 'win32' ? ';' : path.delimiter;
  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = pathMod.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const EDITOR_DEFINITIONS = [
  { id: 'vscode', label: 'VS Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'obsidian', label: 'Obsidian' },
  { id: 'typora', label: 'Typora' },
  { id: 'default', label: '系统默认程序' }
];
const EDITOR_LABELS = new Map(EDITOR_DEFINITIONS.map(item => [item.id, item.label]));

function firstExisting(candidates, existsSync) {
  return candidates.find(candidate => candidate && existsSync(candidate)) || null;
}

function findOnPath(names, { platform, env, existsSync, which }) {
  if (typeof which === 'function') {
    return names.map(name => which(name)).find(Boolean) || null;
  }
  return findExecutableOnPath(names, env, existsSync, platform);
}

function siblingWindowsExe(cmdPath, relativeTargets, existsSync) {
  if (!cmdPath) return null;
  const dir = path.win32.dirname(cmdPath);
  for (const rel of relativeTargets) {
    const candidate = path.win32.resolve(dir, ...rel);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function detectEditors({ platform = process.platform, env = process.env, existsSync = fsSync.existsSync, which } = {}) {
  const pathOpts = { platform, env, existsSync, which };
  const result = [];
  if (platform === 'win32') {
    const localApp = env.LOCALAPPDATA;
    const progFiles = env.ProgramFiles;
    const progFiles86 = env['ProgramFiles(x86)'];

    const vscodeExe = firstExisting([
      localApp && path.win32.join(localApp, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      progFiles && path.win32.join(progFiles, 'Microsoft VS Code', 'Code.exe'),
      progFiles86 && path.win32.join(progFiles86, 'Microsoft VS Code', 'Code.exe')
    ], existsSync)
      || findOnPath(['Code.exe'], pathOpts)
      || siblingWindowsExe(findOnPath(['code.cmd'], pathOpts), [['..', 'Code.exe']], existsSync);
    if (vscodeExe) result.push({ id: 'vscode', label: 'VS Code', available: true, executable: vscodeExe });

    const cursorExe = firstExisting([
      localApp && path.win32.join(localApp, 'Programs', 'cursor', 'Cursor.exe'),
      progFiles && path.win32.join(progFiles, 'cursor', 'Cursor.exe')
    ], existsSync)
      || findOnPath(['Cursor.exe'], pathOpts)
      || siblingWindowsExe(findOnPath(['cursor.cmd'], pathOpts), [['..', '..', '..', 'Cursor.exe'], ['..', 'Cursor.exe']], existsSync);
    if (cursorExe) result.push({ id: 'cursor', label: 'Cursor', available: true, executable: cursorExe });

    const obsidianExe = firstExisting([
      localApp && path.win32.join(localApp, 'Programs', 'Obsidian', 'Obsidian.exe'),
      localApp && path.win32.join(localApp, 'Programs', 'obsidian', 'Obsidian.exe'),
      localApp && path.win32.join(localApp, 'Obsidian', 'Obsidian.exe'),
      progFiles && path.win32.join(progFiles, 'Obsidian', 'Obsidian.exe')
    ], existsSync)
      || findOnPath(['Obsidian.exe'], pathOpts)
      || siblingWindowsExe(findOnPath(['Obsidian.com'], pathOpts), [['Obsidian.exe']], existsSync);
    if (obsidianExe) result.push({ id: 'obsidian', label: 'Obsidian', available: true, executable: obsidianExe });

    const typoraExe = firstExisting([
      progFiles && path.win32.join(progFiles, 'Typora', 'Typora.exe'),
      progFiles86 && path.win32.join(progFiles86, 'Typora', 'Typora.exe'),
      localApp && path.win32.join(localApp, 'Programs', 'Typora', 'Typora.exe')
    ], existsSync)
      || findOnPath(['Typora.exe'], pathOpts);
    if (typoraExe) result.push({ id: 'typora', label: 'Typora', available: true, executable: typoraExe });
  } else if (platform === 'darwin') {
    const home = env.HOME;
    const vscodeCli = firstExisting([
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      home && path.posix.join(home, 'Applications', 'Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code')
    ], existsSync) || findOnPath(['code'], pathOpts);
    const vscodeApp = firstExisting([
      '/Applications/Visual Studio Code.app',
      home && path.posix.join(home, 'Applications', 'Visual Studio Code.app')
    ], existsSync);
    if (vscodeCli) result.push({ id: 'vscode', label: 'VS Code', available: true, executable: vscodeCli });
    else if (vscodeApp) result.push({ id: 'vscode', label: 'VS Code', available: true, appPath: vscodeApp });

    const cursorCli = firstExisting([
      '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
      home && path.posix.join(home, 'Applications', 'Cursor.app', 'Contents', 'Resources', 'app', 'bin', 'cursor')
    ], existsSync) || findOnPath(['cursor'], pathOpts);
    const cursorApp = firstExisting([
      '/Applications/Cursor.app',
      home && path.posix.join(home, 'Applications', 'Cursor.app')
    ], existsSync);
    if (cursorCli) result.push({ id: 'cursor', label: 'Cursor', available: true, executable: cursorCli });
    else if (cursorApp) result.push({ id: 'cursor', label: 'Cursor', available: true, appPath: cursorApp });

    const obsidianApp = firstExisting([
      '/Applications/Obsidian.app',
      home && path.posix.join(home, 'Applications', 'Obsidian.app')
    ], existsSync);
    if (obsidianApp) result.push({ id: 'obsidian', label: 'Obsidian', available: true, appPath: obsidianApp });

    const typoraApp = firstExisting([
      '/Applications/Typora.app',
      home && path.posix.join(home, 'Applications', 'Typora.app')
    ], existsSync);
    if (typoraApp) result.push({ id: 'typora', label: 'Typora', available: true, appPath: typoraApp });
  } else {
    const home = env.HOME;
    const vscodeBin = findOnPath(['code'], pathOpts) || firstExisting([
      '/usr/bin/code',
      '/usr/share/code/code',
      '/snap/bin/code'
    ], existsSync);
    if (vscodeBin) result.push({ id: 'vscode', label: 'VS Code', available: true, executable: vscodeBin });

    const cursorBin = findOnPath(['cursor'], pathOpts);
    if (cursorBin) result.push({ id: 'cursor', label: 'Cursor', available: true, executable: cursorBin });

    const obsidianBin = findOnPath(['obsidian'], pathOpts) || firstExisting([
      '/usr/bin/obsidian',
      '/snap/bin/obsidian',
      '/var/lib/flatpak/exports/bin/md.obsidian.Obsidian',
      home && path.posix.join(home, '.local', 'share', 'flatpak', 'exports', 'bin', 'md.obsidian.Obsidian')
    ], existsSync);
    if (obsidianBin) result.push({ id: 'obsidian', label: 'Obsidian', available: true, executable: obsidianBin });

    const typoraBin = findOnPath(['typora'], pathOpts) || firstExisting(['/usr/bin/typora'], existsSync);
    if (typoraBin) result.push({ id: 'typora', label: 'Typora', available: true, executable: typoraBin });
  }
  result.push({ id: 'default', label: '系统默认程序', available: true });
  return result;
}

export function listAvailableEditors(options = {}) {
  return detectEditors(options).map(({ id, label }) => ({ id, label }));
}

export function findObsidianVault(
  realPath,
  { platform = process.platform, env = process.env, readFileSync = fsSync.readFileSync, realpathSync = fsSync.realpathSync } = {}
) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const configCandidates = platform === 'win32'
    ? [env.APPDATA ? path.win32.join(env.APPDATA, 'obsidian', 'obsidian.json') : null]
    : platform === 'darwin'
      ? [env.HOME ? path.posix.join(env.HOME, 'Library', 'Application Support', 'obsidian', 'obsidian.json') : null]
      : [
          env.XDG_CONFIG_HOME
            ? path.posix.join(env.XDG_CONFIG_HOME, 'obsidian', 'obsidian.json')
            : (env.HOME ? path.posix.join(env.HOME, '.config', 'obsidian', 'obsidian.json') : null),
          env.HOME ? path.posix.join(env.HOME, '.var', 'app', 'md.obsidian.Obsidian', 'config', 'obsidian', 'obsidian.json') : null
        ];
  const normalize = target => {
    let resolved;
    try { resolved = realpathSync(target); }
    catch { resolved = pathMod.resolve(target); }
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const fileNorm = normalize(realPath);
  let parsedAny = false;
  for (const configPath of configCandidates.filter(Boolean)) {
    let raw;
    try { raw = readFileSync(configPath, 'utf8'); }
    catch { continue; }
    let data;
    try { data = JSON.parse(raw); }
    catch { continue; }
    if (!data || typeof data !== 'object' || !data.vaults || typeof data.vaults !== 'object' || Array.isArray(data.vaults)) continue;
    parsedAny = true;
    for (const entry of Object.values(data.vaults)) {
      if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) continue;
      const vaultNorm = normalize(entry.path);
      const rel = pathMod.relative(vaultNorm, fileNorm);
      if (rel === '' || (!rel.startsWith(`..${pathMod.sep}`) && rel !== '..' && !pathMod.isAbsolute(rel))) {
        return { status: 'found', vaultPath: entry.path };
      }
    }
  }
  return { status: parsedAny ? 'not_in_vault' : 'unknown' };
}

export function resolveOpenDocumentCommand(realPath, editorId = 'default', options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  if (typeof editorId !== 'string' || !EDITOR_LABELS.has(editorId)) {
    throw new Error('不支持的外部编辑器');
  }
  let line;
  if (options.line !== undefined && options.line !== null) {
    if (!Number.isInteger(options.line) || options.line < 1 || options.line > 1000000) {
      throw new Error('行号参数无效');
    }
    line = options.line;
  }
  const entry = detectEditors(options).find(item => item.id === editorId);
  if (!entry) {
    throw new Error(`未检测到已安装的 ${EDITOR_LABELS.get(editorId)}，请改用其他编辑器`);
  }
  const editor = { id: entry.id, label: entry.label };
  if (editorId === 'default') {
    if (platform === 'win32') {
      return { command: path.win32.join(env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: [realPath], editor };
    }
    if (platform === 'darwin') {
      return { command: 'open', args: [realPath], editor };
    }
    return { command: 'xdg-open', args: [realPath], editor };
  }
  if (editorId === 'vscode' || editorId === 'cursor') {
    if (entry.executable) {
      return { command: entry.executable, args: line ? ['--goto', `${realPath}:${line}`] : [realPath], editor };
    }
    return { command: 'open', args: ['-a', entry.appPath, realPath], editor };
  }
  if (editorId === 'typora') {
    if (entry.executable) {
      return { command: entry.executable, args: [realPath], editor };
    }
    return { command: 'open', args: ['-a', entry.appPath, realPath], editor };
  }
  // obsidian
  const vault = findObsidianVault(realPath, options);
  if (vault.status === 'not_in_vault') {
    throw new Error('该文件不在已注册的 Obsidian 仓库中，无法直接用 Obsidian 打开；可先将其所在目录添加到 Obsidian，或改用其他编辑器');
  }
  const normalized = platform === 'win32' ? realPath.replaceAll('\\', '/') : realPath;
  const uri = `obsidian://open?path=${encodeURIComponent(normalized)}`;
  if (platform === 'win32') {
    if (entry.executable) return { command: entry.executable, args: [uri], editor };
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', uri], editor };
  }
  if (platform === 'darwin') {
    return { command: 'open', args: [uri], editor };
  }
  return { command: 'xdg-open', args: [uri], editor };
}

export async function openDocumentInEditor(library, { id, editor = 'default', line } = {}, options = {}) {
  const file = library.files.get(id);
  if (!file) throw new Error('未找到文档，请刷新文档库');
  const real = await library.allowedPath(file.path);
  const spec = resolveOpenDocumentCommand(real, editor, { ...options, line });
  await new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, { detached: true, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error(`无法启动 ${spec.editor.label}，请检查安装状态或改用其他编辑器`)));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { editor: spec.editor };
}

export function resolveBrowserCommand(
  url,
  mode = 'browser',
  { platform = process.platform, env = process.env, existsSync = fsSync.existsSync, which } = {}
) {
  if (mode === 'none') return null;
  if (mode === 'app') {
    let appBin = null;
    if (platform === 'win32') {
      const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
      const suffixes = [
        ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
        ['Google', 'Chrome', 'Application', 'chrome.exe']
      ];
      for (const suffix of suffixes) {
        for (const root of roots) {
          const candidate = path.win32.join(root, ...suffix);
          if (existsSync(candidate)) { appBin = candidate; break; }
        }
        if (appBin) break;
      }
    } else if (platform === 'darwin') {
      const candidates = [
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium'
      ];
      appBin = candidates.find(candidate => existsSync(candidate)) || null;
    } else {
      const names = ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser'];
      appBin = typeof which === 'function'
        ? names.map(name => which(name)).find(Boolean) || null
        : findExecutableOnPath(names, env, existsSync);
    }
    if (appBin) {
      return { command: appBin, args: [`--app=${url}`], appMode: true };
    }
  }
  if (platform === 'win32') {
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], appMode: false };
  }
  if (platform === 'darwin') {
    return { command: 'open', args: [url], appMode: false };
  }
  return { command: 'xdg-open', args: [url], appMode: false };
}

export function openReaderUrl(url, mode = 'browser', options = {}) {
  const spec = resolveBrowserCommand(url, mode, options);
  if (!spec) return null;
  try {
    const child = spawn(spec.command, spec.args, { detached: true, windowsHide: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return spec;
  } catch {
    return null;
  }
}
