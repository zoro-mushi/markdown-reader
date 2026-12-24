import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const windows = process.platform === 'win32';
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

function findExecutableOnPath(names, env, existsSync) {
  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveFolderPickerCommand({
  platform = process.platform,
  env = process.env,
  existsSync = fsSync.existsSync,
  which
} = {}) {
  if (platform === 'win32') {
    const executable = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { command: executable, args: ['-NoProfile', '-STA', '-Command', picker], kind: 'powershell' };
  }
  if (platform === 'darwin') {
    return {
      command: 'osascript',
      args: ['-e', 'POSIX path of (choose folder with prompt "选择 Markdown 文件夹")'],
      kind: 'osascript'
    };
  }
  if (!(env.DISPLAY || env.WAYLAND_DISPLAY)) return null;
  const pick = typeof which === 'function'
    ? name => which(name)
    : name => findExecutableOnPath([name], env, existsSync);
  const zenity = pick('zenity');
  if (zenity) {
    return { command: zenity, args: ['--file-selection', '--directory', '--title=选择 Markdown 文件夹'], kind: 'zenity' };
  }
  const kdialog = pick('kdialog');
  if (kdialog) {
    return { command: kdialog, args: ['--getexistingdirectory', '.', '--title', '选择 Markdown 文件夹'], kind: 'kdialog' };
  }
  return null;
}

export const canPickFolder = Boolean(resolveFolderPickerCommand());

export async function pickFolder(options = {}) {
  const spec = resolveFolderPickerCommand(options);
  if (!spec) throw new Error('请手动输入文件夹路径');
  try {
    const { stdout } = await run(spec.command, spec.args, { windowsHide: true, timeout: 180000 });
    return stdout.trim();
  } catch (error) {
    // Cancel exits non-zero in osascript (-128), zenity (1), and kdialog (1).
    const stderr = String(error?.stderr || '');
    if ((spec.kind === 'osascript' && /User canceled|-128/i.test(stderr)) ||
        ((spec.kind === 'zenity' || spec.kind === 'kdialog') && error?.code === 1)) {
      return '';
    }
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
