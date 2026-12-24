#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultAppDir = path.resolve(scriptDir, '..');

function quoteDesktopArg(value) {
  return `"${String(value).replace(/(["\\$`])/g, '\\$1')}"`;
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function quoteShell(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function psString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function planShortcuts({
  appDir = defaultAppDir,
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  mode = 'app',
  target = 'desktop',
  name = '鎏页 Markdown 阅读器',
  stopShortcut = false
} = {}) {
  if (!['app', 'browser'].includes(mode)) throw new Error('参数 --mode 仅支持 app 或 browser');
  if (!['desktop', 'start-menu', 'both'].includes(target)) {
    throw new Error('参数 --target 仅支持 desktop、start-menu 或 both');
  }

  const dirs = [];
  if (platform === 'win32') {
    if (target === 'desktop' || target === 'both') {
      dirs.push({ kind: 'desktop', dir: path.win32.join(env.USERPROFILE || home, 'Desktop') });
    }
    if (target === 'start-menu' || target === 'both') {
      dirs.push({
        kind: 'start-menu',
        dir: path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      });
    }
  } else if (platform === 'darwin') {
    if (target === 'desktop' || target === 'both') dirs.push({ kind: 'desktop', dir: path.posix.join(home, 'Desktop') });
    if (target === 'start-menu' || target === 'both') dirs.push({ kind: 'start-menu', dir: path.posix.join(home, 'Applications') });
  } else {
    if (target === 'desktop' || target === 'both') dirs.push({ kind: 'desktop', dir: path.posix.join(home, 'Desktop') });
    if (target === 'start-menu' || target === 'both') {
      dirs.push({ kind: 'start-menu', dir: path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), 'applications') });
    }
  }

  const items = [];
  const stopName = `停止${name}`;
  for (const { kind, dir } of dirs) {
    if (platform === 'win32') {
      const launchPath = path.win32.join(dir, `${name}.lnk`);
      const vbsPath = path.win32.join(appDir, 'start-silent.vbs');
      const iconPath = path.win32.join(appDir, 'public', 'icon.ico');
      items.push({
        platform,
        kind,
        action: 'start',
        type: 'windows-lnk',
        path: launchPath,
        targetPath: 'wscript.exe',
        arguments: `"${vbsPath}" --${mode}`,
        workingDirectory: appDir,
        iconLocation: `${iconPath},0`,
        description: name
      });
      if (stopShortcut) {
        const stopPath = path.win32.join(dir, `${stopName}.lnk`);
        items.push({
          platform,
          kind,
          action: 'stop',
          type: 'windows-lnk',
          path: stopPath,
          targetPath: path.win32.join(appDir, 'stop.cmd'),
          arguments: '',
          workingDirectory: appDir,
          iconLocation: `${iconPath},0`,
          description: stopName
        });
      }
    } else if (platform === 'darwin') {
      const appPath = path.posix.join(dir, `${name}.app`);
      const launcherScript = path.posix.join(appDir, 'scripts', 'launcher.mjs');
      const launchExec = [
        '#!/bin/sh',
        `cd ${quoteShell(appDir)} || exit 1`,
        `exec node ${quoteShell(launcherScript)} start --background --${mode} "$@"`
      ].join('\n') + '\n';
      const infoPlist = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        `<key>CFBundleName</key><string>${escapeXml(name)}</string>`,
        '<key>CFBundleIdentifier</key><string>local.markdown-reader.launcher</string>',
        '<key>CFBundleExecutable</key><string>launch</string>',
        '<key>CFBundlePackageType</key><string>APPL</string>',
        '<key>LSBackgroundOnly</key><true/>',
        '</dict></plist>'
      ].join('\n') + '\n';
      items.push({
        platform,
        kind,
        action: 'start',
        type: 'macos-app',
        path: appPath,
        files: {
          'Contents/Info.plist': infoPlist,
          'Contents/MacOS/launch': launchExec
        }
      });
      if (stopShortcut) {
        const stopPath = path.posix.join(dir, `${stopName}.command`);
        const stopExec = [
          '#!/bin/sh',
          `cd ${quoteShell(appDir)} || exit 1`,
          `exec node ${quoteShell(launcherScript)} stop`
        ].join('\n') + '\n';
        items.push({
          platform,
          kind,
          action: 'stop',
          type: 'file',
          path: stopPath,
          content: stopExec,
          mode: 0o755
        });
      }
    } else {
      const launcherScript = path.posix.join(appDir, 'scripts', 'launcher.mjs');
      const iconPath = path.posix.join(appDir, 'public', 'favicon.svg');
      const desktopEntry = [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${name}`,
        'Comment=本地 Markdown 阅读器',
        `Exec=node ${quoteDesktopArg(launcherScript)} start --background --${mode}`,
        `Path=${appDir}`,
        `Icon=${iconPath}`,
        'Terminal=false',
        'Categories=Office;Utility;'
      ].join('\n') + '\n';
      items.push({
        platform,
        kind,
        action: 'start',
        type: 'linux-desktop',
        path: path.posix.join(dir, 'markdown-reader.desktop'),
        content: desktopEntry,
        mode: 0o755
      });
      if (stopShortcut) {
        const stopEntry = [
          '[Desktop Entry]',
          'Type=Application',
          `Name=${stopName}`,
          'Comment=停止本地 Markdown 阅读器后台服务',
          `Exec=node ${quoteDesktopArg(launcherScript)} stop`,
          `Path=${appDir}`,
          `Icon=${iconPath}`,
          'Terminal=false',
          'Categories=Office;Utility;'
        ].join('\n') + '\n';
        items.push({
          platform,
          kind,
          action: 'stop',
          type: 'linux-desktop',
          path: path.posix.join(dir, 'markdown-reader-stop.desktop'),
          content: stopEntry,
          mode: 0o755
        });
      }
    }
  }
  return items;
}

function buildWindowsCreateScript(items) {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    '$shell = New-Object -ComObject WScript.Shell'
  ];
  for (const item of items) {
    lines.push(
      `$parent = Split-Path -Parent ${psString(item.path)}`,
      'if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }',
      `$shortcut = $shell.CreateShortcut(${psString(item.path)})`,
      `$shortcut.TargetPath = ${psString(item.targetPath)}`,
      `$shortcut.Arguments = ${psString(item.arguments)}`,
      `$shortcut.WorkingDirectory = ${psString(item.workingDirectory)}`,
      `$shortcut.IconLocation = ${psString(item.iconLocation)}`,
      `$shortcut.Description = ${psString(item.description)}`,
      '$shortcut.Save()'
    );
  }
  return lines.join('\n');
}

function runPowerShell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: 'inherit'
  });
}

function parseArgs(argv) {
  const options = {
    mode: 'app',
    target: 'desktop',
    name: '鎏页 Markdown 阅读器',
    stopShortcut: false,
    remove: false,
    dryRun: false
  };
  const readValue = (i, token, flag) => {
    const eq = token.indexOf('=');
    if (eq !== -1) return { value: token.slice(eq + 1), next: i };
    if (i + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`);
    return { value: argv[i + 1], next: i + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--mode' || token.startsWith('--mode=')) {
      const { value, next } = readValue(i, token, '--mode');
      options.mode = value;
      i = next;
    } else if (token === '--target' || token.startsWith('--target=')) {
      const { value, next } = readValue(i, token, '--target');
      options.target = value;
      i = next;
    } else if (token === '--name' || token.startsWith('--name=')) {
      const { value, next } = readValue(i, token, '--name');
      if (!value.trim()) throw new Error('参数 --name 不能为空');
      options.name = value.trim();
      i = next;
    } else if (token === '--stop-shortcut') options.stopShortcut = true;
    else if (token === '--remove') options.remove = true;
    else if (token === '--dry-run') options.dryRun = true;
    else if (token === '--help' || token === '-h') options.help = true;
    else throw new Error(`未知参数：${token}`);
  }
  return options;
}

async function applyShortcuts(items, { remove = false } = {}) {
  if (remove) {
    for (const item of items) {
      await fs.rm(item.path, { recursive: true, force: true });
      console.log(`已移除：${item.path}`);
    }
    return;
  }
  const winItems = items.filter(item => item.type === 'windows-lnk');
  if (winItems.length) {
    runPowerShell(buildWindowsCreateScript(winItems));
    for (const item of winItems) console.log(`已创建：${item.path}`);
  }
  for (const item of items) {
    if (item.type === 'windows-lnk') continue;
    if (item.type === 'macos-app') {
      await fs.mkdir(path.join(item.path, 'Contents', 'MacOS'), { recursive: true });
      await fs.writeFile(path.join(item.path, 'Contents', 'Info.plist'), item.files['Contents/Info.plist'], 'utf8');
      const launchFile = path.join(item.path, 'Contents', 'MacOS', 'launch');
      await fs.writeFile(launchFile, item.files['Contents/MacOS/launch'], { encoding: 'utf8', mode: 0o755 });
      await fs.chmod(launchFile, 0o755);
      console.log(`已创建：${item.path}`);
    } else {
      await fs.mkdir(path.dirname(item.path), { recursive: true });
      await fs.writeFile(item.path, item.content, { encoding: 'utf8', mode: item.mode || 0o755 });
      await fs.chmod(item.path, item.mode || 0o755);
      console.log(`已创建：${item.path}`);
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      '用法：node scripts/shortcut.mjs [选项]',
      '',
      '选项：',
      '  --mode app|browser            打开模式（默认 app 独立窗口）',
      '  --target desktop|start-menu|both  创建位置（默认 desktop）',
      '  --name <名称>                 快捷方式名称（默认：鎏页 Markdown 阅读器）',
      '  --stop-shortcut               同时创建停止服务的快捷方式',
      '  --remove                      移除对应的快捷方式',
      '  --dry-run                     仅预览计划，不写入文件'
    ].join('\n'));
    return;
  }
  const items = planShortcuts({
    appDir: defaultAppDir,
    mode: options.mode,
    target: options.target,
    name: options.name,
    stopShortcut: options.stopShortcut || options.remove
  });
  if (options.dryRun) {
    console.log(JSON.stringify({ remove: options.remove, items }, null, 2));
    return;
  }
  await applyShortcuts(items, { remove: options.remove });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
