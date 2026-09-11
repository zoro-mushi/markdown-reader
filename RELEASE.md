# v0.2.0 发布清单

这份清单用于把 v0.2.0 优化版整理成可供朋友克隆和试用的版本。v0.1.0 和 v0.1.1 标签保持不变；文档不代替项目所有者对许可证和公开范围的确认。

## 发布前检查

- [x] 确认待发布范围中没有个人 Markdown、.reader-data、浏览器数据、日志、node_modules 和测试输出；示例阅读器截图仅展示仓库内示例内容。
- [x] 已选择并加入 MIT LICENSE，版权标识为木石。
- [ ] 在 Node.js 22 或更新版本的干净目录执行依赖安装和自动测试。
- [x] 双击 start.cmd，添加 examples，确认文件筛选、查找、目录、主题、标注、挖空、Mermaid 缩放、文档树展开/折叠、文件夹排序、宽屏布局和目录横向溢出修复可用。
- [x] 检查 README、SPEC、CHANGELOG、package.json 和 package-lock.json 的版本号、日期和功能描述一致。
- [x] 确认版本标签使用 v0.2.0；已有 v0.1.0 和 v0.1.1 标签不移动。

## 本地 Git 准备

以下命令只在完成上面的检查并确认许可证后执行：

~~~~powershell
git status
git add README.md SPEC.md CHANGELOG.md RELEASE.md examples/assets/reading-notes-reader.png examples/assets/welcome-reader.png public/app.js public/index.html public/styles.css package.json package-lock.json
git commit -m "chore(release): 准备 v0.2.0 优化版"
git tag -a v0.2.0 -m "v0.2.0"
~~~~

当前项目默认分支是 master。如果远程仓库也使用该分支，可继续使用 master；不要在没有必要时为了改名增加一次分支迁移。

## 推送到远程仓库

先在 GitHub 或 Gitea 创建空仓库，再执行：

~~~~powershell
git remote add origin <仓库地址>
git push -u origin master
git push origin v0.2.0
~~~~

新版发布后，应在远程仓库以 v0.2.0 标签创建 Release，并把 CHANGELOG 中对应章节作为发布说明。不要移动已有的 v0.1.0 和 v0.1.1 标签。仓库可先保持公开只读使用，朋友需要参与维护时再单独授予写权限。
