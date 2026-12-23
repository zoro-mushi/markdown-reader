import { execFile, spawn } from 'node:child_process';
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
