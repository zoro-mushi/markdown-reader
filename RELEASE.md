# v0.3.0 发布记录

版本日期：2026-09-14。本版提供两侧导航调宽、顶部布局修复与浏览器偏好容错；完整说明见 CHANGELOG。保留已有 v0.1.0、v0.1.1 和 v0.2.0 标签。

## 发布前验证

- [x] 提交范围不包含个人 Markdown、.reader-data、浏览器数据、日志、node_modules 或测试截图。
- [x] Windows / Node.js 22.22.2 下，在独立临时目录完成 npm ci，现有 6 项自动测试全部通过。
- [x] 在该干净目录启动 HTTP 服务，验证页面及静态资源可访问、注册 examples 目录并读取示例文档。
- [x] 浏览器验证两侧拖拽、刷新恢复、双击重置、键盘调整和导航折叠。
- [x] 检查 390–1920px 多个窗口宽度下的标题完整性、小屏抽屉及正文空间约束。
- [x] 浏览器故障注入验证偏好损坏、存储读写被禁止时的提示与页面可用性。
- [x] JavaScript 语法、暂存 diff 空白检查通过。
- [x] README、SPEC、CHANGELOG、package.json 与 package-lock.json 同步为 v0.3.0。

上述干净目录验证使用当前 Windows 主机，未声称已在另一台机器或所有操作系统完成验收。远程 Linux 测试结果以 GitHub Actions 对应提交记录为准。

## 发布内容与流程

本版提交到 origin/master，以新建的 v0.3.0 注释标签标记相同提交，并在 GitHub 创建对应 Release。发行说明采用 CHANGELOG 中的 0.3.0 章节，不上传本地文档或测试产物，也不发布 npm 包。

发布地址：https://github.com/zoro-mushi/markdown-reader/releases/tag/v0.3.0

后续修订使用新版本标签，不移动现有标签。远程发布状态以该 Release 页面与 GitHub Actions 为准。
