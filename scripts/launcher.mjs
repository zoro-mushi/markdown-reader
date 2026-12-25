#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultConfigPath, initUserConfig, resolveRuntimeConfig } from '../lib/config.js';
import { openReaderUrl } from '../lib/desktop.js';
import { probeHealth, registerRootsOnRunning } from '../server.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const serverPath = path.join(appDir, 'server.js');

function checkDependencies() {
  const marker = path.join(appDir, 'node_modules', 'markdown-it', 'package.json');
  if (!fsSync.existsSync(marker)) {
    throw new Error('缺少项目依赖，请先在项目目录运行 npm ci（内网离线环境请同时解压离线依赖包）。');
  }
  const buildInfoPath = path.join(appDir, 'BUILD_INFO.json');
  const lockStampPath = path.join(appDir, 'node_modules', '.reader-lock-sha256');
  if (fsSync.existsSync(buildInfoPath) && fsSync.existsSync(lockStampPath)) {
    try {
      const buildInfo = JSON.parse(fsSync.readFileSync(buildInfoPath, 'utf8'));
      const installedStamp = fsSync.readFileSync(lockStampPath, 'utf8').trim();
      if (buildInfo.lockfileSha256 && installedStamp && buildInfo.lockfileSha256 !== installedStamp) {
        console.warn('警告：检测到代码包的 package-lock.json 与当前离线 node_modules 版本不一致，请同步更新依赖包（pack:deps 或 pack:full）。');
      }
    } catch {
      // Ignore unreadable version stamps.
    }
  }
}

function parseConfigArgs(argv) {
  const options = {
    init: false,
    show: false,
    portable: false,
    force: false,
    port: undefined,
    dataDir: undefined,
    openMode: undefined,
    editor: undefined
  };
  const readValue = (i, token, flag) => {
    const eq = token.indexOf('=');
    if (eq !== -1) return { value: token.slice(eq + 1), next: i };
    if (i + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`);
    return { value: argv[i + 1], next: i + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--init') options.init = true;
    else if (token === '--show') options.show = true;
    else if (token === '--portable') options.portable = true;
    else if (token === '--force') options.force = true;
    else if (token === '--port' || token.startsWith('--port=')) {
      const { value, next } = readValue(i, token, '--port');
      options.port = value;
      i = next;
    } else if (token === '--data-dir' || token.startsWith('--data-dir=')) {
      const { value, next } = readValue(i, token, '--data-dir');
      options.dataDir = value;
      i = next;
    } else if (token === '--open-mode' || token.startsWith('--open-mode=')) {
      const { value, next } = readValue(i, token, '--open-mode');
      options.openMode = value;
      i = next;
    } else if (token === '--editor' || token.startsWith('--editor=')) {
      const { value, next } = readValue(i, token, '--editor');
      options.editor = value;
      i = next;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (!options.init) options.show = true;
  return options;
}

function formatEditorSummary(editor, editorSource) {
  if (!editor?.enabled) return '未启用';
  return `${editor.label}（${editor.supportsLine ? '支持行号直达' : '仅文档级打开'}，来源：${editorSource}）`;
}

function printHelp() {
  console.log([
    '用法：node scripts/launcher.mjs <命令> [选项]',
    '',
    '命令：',
    '  start [选项] [文档目录...]  启动阅读器（默认命令，已运行时自动复用实例）',
    '  stop [选项]                 优雅停止当前端口上的本地阅读器服务',
    '  status [选项]               查看当前运行状态与生效配置',
    '  config --show               查看当前生效的端口、数据目录与配置来源',
    '  config --init [选项]        生成外部配置文件（--portable 生成应用目录配置）',
    '',
    '常用启动选项：',
    '  --open / --no-open          是否自动打开浏览器',
    '  --app / --browser           独立 App 窗口模式 / 默认浏览器标签页模式',
    '  --background, -d            后台静默启动并将日志写入数据目录',
    '  --port <端口>               指定端口（默认 4318）',
    '  --data-dir <目录>           指定外部数据目录',
    '  --config <文件>             指定配置文件路径',
    '  --editor <预设|路径|none>   启用或关闭外部编辑器联动（如 vscode、cursor）',
    '  --add-root <目录>           启动或复用时注册文档文件夹（可重复）',
    '  --examples                  启动内置示例库'
  ].join('\n'));
}

function formatStatus(config, health) {
  const address = `http://127.0.0.1:${config.port}`;
  const editorLine = `外部编辑器：${formatEditorSummary(config.editor, config.editorSource)}`;
  if (health) {
    console.log([
      `状态：运行中`,
      `地址：${address}`,
      `PID：${health.pid}`,
      `版本：${health.version}`,
      `数据目录：${health.dataDir}`,
      editorLine,
      ...(config.configPath ? [`配置文件：${config.configPath}`] : [])
    ].join('\n'));
    return;
  }
  console.log([
    `状态：未运行`,
    `默认地址：${address}`,
    `数据目录：${config.dataDir}（来源：${config.dataDirSource}）`,
    `打开模式：${config.openMode}`,
    editorLine,
    ...(config.configPath ? [`配置文件：${config.configPath}`] : [])
  ].join('\n'));
}

async function handleStart(restArgs) {
  const config = resolveRuntimeConfig({ appDir, argv: restArgs, env: process.env });
  if (config.help) {
    printHelp();
    return;
  }
  checkDependencies();

  const address = `http://127.0.0.1:${config.port}`;
  const existing = await probeHealth(config.port);
  if (existing) {
    await registerRootsOnRunning(config.port, config.addRoots);
    if (config.shouldOpen) openReaderUrl(address, config.openMode);
    console.log(`阅读器已在运行：${address}（已复用现有实例，PID ${existing.pid}）`);
    return;
  }

  if (config.examples && !fsSync.existsSync(path.join(appDir, 'examples'))) {
    throw new Error('当前运行包未包含示例目录 examples/，请使用普通模式启动。');
  }

  if (!config.background) {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [serverPath, ...restArgs], {
        cwd: appDir,
        stdio: 'inherit',
        env: process.env
      });
      const forwardSigInt = () => { if (!child.killed) child.kill('SIGINT'); };
      const forwardSigTerm = () => { if (!child.killed) child.kill('SIGTERM'); };
      process.once('SIGINT', forwardSigInt);
      process.once('SIGTERM', forwardSigTerm);
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        process.removeListener('SIGINT', forwardSigInt);
        process.removeListener('SIGTERM', forwardSigTerm);
        if (signal) process.exitCode = 1;
        else if (code && code !== 0) process.exitCode = code;
        resolve();
      });
    });
    return;
  }

  await fs.mkdir(config.dataDir, { recursive: true });
  const logHandle = await fs.open(config.logFile, 'a');
  const forwarded = [...restArgs, '--no-open'];
  let childExited = null;
  let childError = null;
  const child = spawn(process.execPath, [serverPath, ...forwarded], {
    cwd: appDir,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logHandle.fd, logHandle.fd],
    env: process.env
  });
  child.once('error', err => { childError = err; });
  child.once('exit', (code, signal) => { childExited = { code, signal }; });
  child.unref();
  await logHandle.close();

  const deadline = Date.now() + 8000;
  let ready = null;
  while (Date.now() < deadline) {
    if (childError) throw new Error(`后台启动失败：${childError.message}`);
    ready = await probeHealth(config.port, 500);
    if (ready) break;
    if (childExited) {
      throw new Error(`阅读器启动失败（退出码 ${childExited.code ?? childExited.signal}），请查看日志：${config.logFile}`);
    }
    await delay(120);
  }
  if (!ready) {
    throw new Error(`等待阅读器启动超时（端口 ${config.port}），请查看日志：${config.logFile}`);
  }
  if (config.shouldOpen) openReaderUrl(address, config.openMode);
  console.log(`已在后台启动阅读器：${address}（PID ${ready.pid}）`);
  console.log(`数据目录：${config.dataDir}`);
  console.log(`日志文件：${config.logFile}`);
}

async function handleStop(restArgs) {
  const config = resolveRuntimeConfig({ appDir, argv: restArgs, env: process.env });
  if (config.help) {
    printHelp();
    return;
  }
  const health = await probeHealth(config.port);
  if (!health) {
    await fs.rm(config.runtimeFile, { force: true }).catch(() => {});
    console.log(`阅读器当前未在端口 ${config.port} 运行。`);
    return;
  }

  let runtime;
  try {
    runtime = JSON.parse(await fs.readFile(config.runtimeFile, 'utf8'));
  } catch {
    throw new Error(`检测到端口 ${config.port} 上有运行中的阅读器（PID ${health.pid}），但未找到匹配的会话文件 ${config.runtimeFile}，无法自动关闭。`);
  }
  if (!runtime?.token) {
    throw new Error(`会话文件 ${config.runtimeFile} 缺少校验信息，无法自动关闭（PID ${health.pid}）。`);
  }

  const response = await fetch(`http://127.0.0.1:${config.port}/api/system/shutdown`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Reader-Token': runtime.token
    },
    body: '{}',
    signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(`停止失败（PID ${health.pid}）：${result.error || response.status}`);
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!(await probeHealth(config.port, 400))) {
      await fs.rm(config.runtimeFile, { force: true }).catch(() => {});
      console.log(`已停止本地阅读器服务（端口 ${config.port}）。`);
      return;
    }
    await delay(120);
  }
  throw new Error(`已发送停止指令，但端口 ${config.port}（PID ${health.pid}）尚未退出。`);
}

async function handleStatus(restArgs) {
  const config = resolveRuntimeConfig({ appDir, argv: restArgs, env: process.env });
  if (config.help) {
    printHelp();
    return;
  }
  const health = await probeHealth(config.port);
  formatStatus(config, health);
}

async function handleConfig(restArgs) {
  const options = parseConfigArgs(restArgs);
  if (options.init) {
    const targetPath = options.portable
      ? path.join(appDir, 'reader.config.json')
      : defaultConfigPath();
    const created = await initUserConfig({
      configPath: targetPath,
      port: options.port,
      dataDir: options.dataDir,
      openMode: options.openMode,
      editor: options.editor,
      force: options.force
    });
    console.log(`已创建配置文件：${created.path}`);
    console.log(JSON.stringify(created.config, null, 2));
    return;
  }
  const config = resolveRuntimeConfig({ appDir, argv: [], env: process.env });
  console.log(JSON.stringify({
    port: config.port,
    dataDir: config.dataDir,
    dataDirSource: config.dataDirSource,
    openMode: config.openMode,
    editor: {
      enabled: Boolean(config.editor?.enabled),
      label: config.editor?.enabled ? config.editor.label : '',
      supportsLine: Boolean(config.editor?.enabled && config.editor.supportsLine),
      source: config.editorSource
    },
    editorSummary: `外部编辑器：${formatEditorSummary(config.editor, config.editorSource)}`,
    configPath: config.configPath,
    defaultUserConfigPath: defaultConfigPath(),
    portableConfigPath: path.join(appDir, 'reader.config.json')
  }, null, 2));
}

async function main() {
  const argv = process.argv.slice(2);
  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') {
    printHelp();
    return;
  }
  const known = new Set(['start', 'stop', 'status', 'config']);
  const command = known.has(first) ? first : 'start';
  const restArgs = known.has(first) ? argv.slice(1) : argv;
  if (command === 'start') await handleStart(restArgs);
  else if (command === 'stop') await handleStop(restArgs);
  else if (command === 'status') await handleStatus(restArgs);
  else if (command === 'config') await handleConfig(restArgs);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
