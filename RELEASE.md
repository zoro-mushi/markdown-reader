# v0.4.0 发布记录

版本日期：2026-12-24。本版汇总自 v0.3.0 以来的 17 个提交，涵盖代码高亮、KaTeX 公式与复制、Mermaid 图片复制与修复、多文档标签/收藏/专注阅读、批注挖空侧栏与备份预览、轮询与长文性能优化、阅读导航与保存重试，以及外部配置、单实例快捷启动、桌面快捷方式与内网白名单打包；完整说明见 CHANGELOG。保留已有 v0.1.0、v0.1.1、v0.2.0 和 v0.3.0 标签。

## 发布前验证

- [x] 提交范围不包含个人 Markdown、`.reader-data`、`reader.config.json`、浏览器数据、日志、`node_modules`、`output` 或测试截图。
- [x] Linux / Node.js 22.23.5 下完成 `npm ci`，34 项自动测试全部通过（含 `examples` 链接检查、后台启动/单实例复用/优雅停服、外部配置优先级与 `pack:full` 解包独立运行校验）。
- [x] 验证 `npm run pack:code`（46 个文件，376.5 KB → 125.6 KB zip）与 `npm run pack:full`（1,466 个文件，11.79 MB → 3.92 MB zip）并通过 Python `zipfile.testzip()` 完整性校验。
- [x] GitHub Actions（`Test` 工作流）在 PR #1 上运行通过。
- [x] 项目所有者已在本机拉取 `feat/portable-launcher-pack` 完成验证并确认可合并至 `master`。
- [x] `git diff --check` 无空白异常。
- [x] `README.md`、`SPEC.md`、`CHANGELOG.md`、`RELEASE.md`、`package.json` 与 `package-lock.json` 同步为 v0.4.0。

尚未在当前 Linux 容器中实测办公软件实际粘贴效果（Word/Excel）、手机真机触控以及 macOS 双击 `.command`/`.app` 启动流程，后续按实际使用环境补充验收。

## 发布内容与流程

本版通过 PR 合并至 `origin/master`，以新建的 `v0.4.0` 注释标签标记对应提交，并在 GitHub 创建对应 Release。发行说明采用 `CHANGELOG.md` 中的 `0.4.0` 章节，不上传本地文档、离线包或测试产物，也不发布 npm 包。

发布地址：https://github.com/zoro-mushi/markdown-reader/releases/tag/v0.4.0

后续修订使用新版本标签，不移动现有标签。远程发布状态以该 Release 页面与 GitHub Actions 为准。
