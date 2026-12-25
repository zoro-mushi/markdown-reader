import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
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
  const delim = platform === 'win32' ? ';' : ':';
  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(delim).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = pathMod.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function findWindowsElectronEditor(
  { exeName, cmdNames, fallbackSubpaths },
  env,
  existsSync
) {
  const win = path.win32;
  const dirs = (env.PATH || env.Path || '').split(';').filter(Boolean);
  for (const dir of dirs) {
    const directExe = win.join(dir, exeName);
    if (existsSync(directExe)) return directExe;
    for (const cmdName of cmdNames) {
      if (existsSync(win.join(dir, cmdName))) {
        const up1 = win.resolve(dir, '..', exeName);
        if (existsSync(up1)) return up1;
        const up3 = win.resolve(dir, '..', '..', '..', exeName);
        if (existsSync(up3)) return up3;
      }
    }
  }
  const roots = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
  for (const root of roots) {
    for (const parts of fallbackSubpaths) {
      const candidate = win.join(root, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function wrapWindowsElectronCli(exePath, resolvedArgs, env, existsSync, lineApplied) {
  const cliJs = path.win32.join(path.win32.dirname(exePath), 'resources', 'app', 'out', 'cli.js');
  if (existsSync(cliJs)) {
    return {
      command: exePath,
      args: [cliJs, ...resolvedArgs],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      lineApplied
    };
  }
  return { command: exePath, args: resolvedArgs, lineApplied };
}

function openWithSystemArgs(target, platform, env) {
  if (platform === 'darwin') return { command: 'open', args: [target], lineApplied: false };
  if (platform === 'win32') {
    const ps = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    return {
      command: ps,
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:READER_OPEN_TARGET'],
      env: { ...env, READER_OPEN_TARGET: target },
      lineApplied: false
    };
  }
  return { command: 'xdg-open', args: [target], lineApplied: false };
}

export function resolveEditorCommand(
  editorConfig,
  realPath,
  { line, column, platform = process.platform, env = process.env, home = os.homedir(), existsSync = fsSync.existsSync } = {}
) {
  if (!editorConfig?.enabled) throw new Error('当前未配置外部编辑器');
  const hasLine = Boolean(editorConfig.supportsLine && Number.isInteger(line) && line >= 1);
  const safeLine = hasLine ? line : 1;
  const safeCol = hasLine && Number.isInteger(column) && column >= 1 ? column : 1;
  const template = hasLine ? editorConfig.args : (editorConfig.argsWithoutLine || editorConfig.args);
  const resolvedArgs = template.map(arg =>
    arg.replaceAll('{file}', realPath).replaceAll('{line}', String(safeLine)).replaceAll('{column}', String(safeCol))
  );

  if (editorConfig.preset === 'system') {
    return openWithSystemArgs(realPath, platform, env);
  }
  if (editorConfig.preset === 'obsidian') {
    const uri = `obsidian://open?path=${encodeURIComponent(realPath)}`;
    if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', uri], lineApplied: false };
    if (platform === 'darwin') return { command: 'open', args: [uri], lineApplied: false };
    return { command: 'xdg-open', args: [uri], lineApplied: false };
  }
  if (editorConfig.preset === 'vscode' || editorConfig.preset === 'cursor') {
    const isCode = editorConfig.preset === 'vscode';
    if (platform === 'win32') {
      const exeName = isCode ? 'Code.exe' : 'Cursor.exe';
      const exe = findWindowsElectronEditor(
        isCode
          ? {
            exeName,
            cmdNames: ['code.cmd', 'code'],
            fallbackSubpaths: [
              ['Programs', 'Microsoft VS Code', 'Code.exe'],
              ['Microsoft VS Code', 'Code.exe']
            ]
          }
          : {
            exeName,
            cmdNames: ['cursor.cmd', 'cursor'],
            fallbackSubpaths: [
              ['Programs', 'cursor', 'Cursor.exe'],
              ['Programs', 'Cursor', 'Cursor.exe'],
              ['Cursor', 'Cursor.exe']
            ]
          },
        env,
        existsSync
      );
      if (exe) return wrapWindowsElectronCli(exe, resolvedArgs, env, existsSync, hasLine);
      return { command: exeName, args: resolvedArgs, lineApplied: hasLine };
    }
    if (platform === 'darwin') {
      const onPath = findExecutableOnPath([isCode ? 'code' : 'cursor'], env, existsSync, platform);
      const appCandidates = isCode
        ? [
          '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
          path.posix.join(home, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code')
        ]
        : [
          '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
          path.posix.join(home, 'Applications/Cursor.app/Contents/Resources/app/bin/cursor')
        ];
      const command = onPath || appCandidates.find(c => existsSync(c)) || (isCode ? 'code' : 'cursor');
      return { command, args: resolvedArgs, lineApplied: hasLine };
    }
    const candidates = isCode ? ['code', 'codium'] : ['cursor'];
    const command = findExecutableOnPath(candidates, env, existsSync, platform) || candidates[0];
    return { command, args: resolvedArgs, lineApplied: hasLine };
  }
  if (editorConfig.preset === 'zed') {
    if (platform === 'win32') {
      const roots = [env.LOCALAPPDATA, env.ProgramFiles].filter(Boolean);
      const fallback = roots.map(r => path.win32.join(r, 'Programs', 'Zed', 'Zed.exe')).find(c => existsSync(c));
      return {
        command: findExecutableOnPath(['zed.exe'], env, existsSync, platform) || fallback || 'zed.exe',
        args: resolvedArgs,
        lineApplied: hasLine
      };
    }
    if (platform === 'darwin') {
      const onPath = findExecutableOnPath(['zed'], env, existsSync, platform);
      const appCli = ['/Applications/Zed.app/Contents/MacOS/cli', path.posix.join(home, 'Applications/Zed.app/Contents/MacOS/cli')]
        .find(c => existsSync(c));
      return { command: onPath || appCli || 'zed', args: resolvedArgs, lineApplied: hasLine };
    }
    return { command: findExecutableOnPath(['zed'], env, existsSync, platform) || 'zed', args: resolvedArgs, lineApplied: hasLine };
  }
  if (editorConfig.preset === 'sublime') {
    if (platform === 'win32') {
      const roots = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
      const fallback = roots.map(r => path.win32.join(r, 'Sublime Text', 'subl.exe')).find(c => existsSync(c));
      return {
        command: findExecutableOnPath(['subl.exe'], env, existsSync, platform) || fallback || 'subl.exe',
        args: resolvedArgs,
        lineApplied: hasLine
      };
    }
    if (platform === 'darwin') {
      const onPath = findExecutableOnPath(['subl'], env, existsSync, platform);
      const appCli = ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl', path.posix.join(home, 'Applications/Sublime Text.app/Contents/SharedSupport/bin/subl')]
        .find(c => existsSync(c));
      return { command: onPath || appCli || 'subl', args: resolvedArgs, lineApplied: hasLine };
    }
    return { command: findExecutableOnPath(['subl'], env, existsSync, platform) || 'subl', args: resolvedArgs, lineApplied: hasLine };
  }
  if (editorConfig.preset === 'notepad++') {
    if (platform === 'win32') {
      const roots = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
      const fallback = roots.map(r => path.win32.join(r, 'Notepad++', 'notepad++.exe')).find(c => existsSync(c));
      return {
        command: findExecutableOnPath(['notepad++.exe'], env, existsSync, platform) || fallback || 'notepad++.exe',
        args: resolvedArgs,
        lineApplied: hasLine
      };
    }
    return { command: findExecutableOnPath(['notepad++'], env, existsSync, platform) || 'notepad++', args: resolvedArgs, lineApplied: hasLine };
  }
  if (editorConfig.preset === 'typora') {
    if (platform === 'win32') {
      const roots = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
      const candidates = roots.flatMap(r => [
        path.win32.join(r, 'Programs', 'Typora', 'Typora.exe'),
        path.win32.join(r, 'Typora', 'Typora.exe')
      ]);
      const fallback = candidates.find(c => existsSync(c));
      return {
        command: findExecutableOnPath(['Typora.exe'], env, existsSync, platform) || fallback || 'Typora.exe',
        args: resolvedArgs,
        lineApplied: false
      };
    }
    if (platform === 'darwin') {
      const onPath = findExecutableOnPath(['typora'], env, existsSync, platform);
      if (onPath) return { command: onPath, args: resolvedArgs, lineApplied: false };
      if (existsSync('/Applications/Typora.app') || existsSync(path.posix.join(home, 'Applications/Typora.app'))) {
        return { command: 'open', args: ['-a', 'Typora', realPath], lineApplied: false };
      }
      return { command: 'typora', args: resolvedArgs, lineApplied: false };
    }
    return { command: findExecutableOnPath(['typora'], env, existsSync, platform) || 'typora', args: resolvedArgs, lineApplied: false };
  }
  return { command: editorConfig.command, args: resolvedArgs, lineApplied: hasLine };
}

export async function openInExternalEditor(library, editorConfig, payload = {}, options = {}) {
  if (!editorConfig?.enabled) {
    const error = new Error('当前未配置外部编辑器');
    error.statusCode = 403;
    throw error;
  }
  const { id, line, column } = payload && typeof payload === 'object' ? payload : {};
  if (typeof id !== 'string' || !id.trim()) throw new Error('缺少文档 ID');
  if (line !== undefined && line !== null && (!Number.isInteger(line) || line < 1 || line > 1_000_000)) {
    throw new Error('行号格式无效');
  }
  if (column !== undefined && column !== null && (!Number.isInteger(column) || column < 1 || column > 100_000)) {
    throw new Error('列号格式无效');
  }
  const file = library.files.get(id);
  if (!file) throw new Error('未找到文档，请刷新文档库');
  const real = await library.allowedPath(file.path);
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error('目标路径不是有效文件');
  const spec = resolveEditorCommand(editorConfig, real, { line, column, ...options });
  const spawnImpl = options.spawnImpl || spawn;
  await new Promise((resolve, reject) => {
    const child = spawnImpl(spec.command, spec.args, {
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      ...(spec.env ? { env: spec.env } : {})
    });
    child.once('error', () => reject(new Error(`无法启动 ${editorConfig.label}，请确认编辑器已安装或检查 editor 配置`)));
    child.once('spawn', () => {
      child.unref?.();
      resolve();
    });
  });
  return { ok: true, label: editorConfig.label, lineApplied: Boolean(spec.lineApplied) };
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
        : findExecutableOnPath(names, env, existsSync, platform);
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
