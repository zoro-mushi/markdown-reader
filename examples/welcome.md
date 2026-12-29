---
title: 从这里开始，安心阅读
---
# 从这里开始，安心阅读

欢迎来到鎏页。先试一个小动作：按 **Ctrl + K**，输入 `table`，看看能找到什么。也可以直接从下方选择一篇练习。

> 第一次来？打开[线程池练习](./notes/annotations-and-cloze.md)，选中一句话写批注，再试着把关键词挖空。练习记录保存在当前浏览器，不写回 Markdown。

## 从这里选一条路线

- **整理资料**　[复制表格](./notes/table-playground.md) · [复制代码与公式](./notes/code-and-math.md) · [复制 Mermaid 图片](./notes/mermaid-gallery.md)
- **切换阅读**　[管理标签与收藏](./notes/reading-workspace.md) · [查找与定位](./notes/search-and-navigation.md) · [长文续读](./scenarios/long-document.md)
- **复习与备份**　[批注和挖空](./notes/annotations-and-cloze.md) · [备份、恢复与撤销](./notes/learning-backup.md) · [快捷操作速查](./notes/shortcuts.md)
- **熟悉环境**　[管理文档库](./notes/library-management.md) · [调整外观](./notes/reading-appearance.md) · [核对字数](./notes/document-statistics.md) · [自动更新](./notes/live-update.md)

## 先复制一张图

点击图形右上角的「复制图片」，粘贴到支持图片的笔记里。想改图时，展开旁边的箭头，选择「复制 Mermaid 源码」。

```mermaid
flowchart LR
    A[阅读原文] --> B[写下批注] --> C[挖空自测]
    C --> D{记住了吗}
    D -->|还没| B
    D -->|记住了| E[归档笔记]
```

## 全部功能体验清单

**试试普通图片**　打开[任务分配图](./notes/annotations-and-cloze.md#看图核对订单去向)，点击图片或「查看原图」链接放大、拖动、复制 PNG 或保存原图。点击右上角 ×、空白背景或按 Esc 仅关闭图片。

从左列选择练习，按右列核对结果。可以一次只试一项，随时从右侧目录回到这张表。

| 练习入口 | 试一试 |
| --- | --- |
| [文档库管理](./notes/library-management.md) | 查看扫描上限并优先扫描子目录，核对模板周报、连续替换后恢复多组记录和继续中断的清理，悬停文件名，用键盘浏览文件树，添加临时文件夹，展开、折叠和排序，隐藏再恢复文档，复制路径、在系统中定位并调用外部编辑器 |
| [同名文件](./scenarios/java/introduction.md) · [另一份笔记](./scenarios/python/introduction.md) | 搜索 introduction，靠路径区分 Java 和 Python 两篇笔记 |
| [阅读外观](./notes/reading-appearance.md) | 预览排版、应用预设、恢复默认，关闭排版后返回上一个右侧面板，切换明暗、强调色和字号，调整侧栏，检查窄屏抽屉与触屏操作 |
| [文档统计](./notes/document-statistics.md) | 核对字数、阅读时间、代码行数、图片与标题数量 |
| [标签、收藏与专注](./notes/reading-workspace.md) | 区分同名标签，从全部标签切换，右击定位、收藏、复制路径，固定、拖动和恢复标签，筛选最近阅读，撤销取消收藏，原位进出专注 |
| [查找与导航](./notes/search-and-navigation.md) | 折叠目录、复制章节链接、上下节跳转、查看上下文列表，跨粗体和链接查找，恢复筛选，用浏览器前进与后退回到章节 |
| [长文续读](./scenarios/long-document.md) | 添加多枚书签、用键盘在段落入口间移动、跨文档定位、核对同章重复摘录和修复书签，返回顶部和原处，跳转文末，在重复段落间核对续读位置 |
| [表格复制与列宽](./notes/table-playground.md) | 拖动/双击/键盘调整列宽、记忆与重置、表头吸顶与滚动提示，复制整表、指定行列、Markdown、TSV 和保留列宽的 PNG，核对成功提示与挖空遮挡 |
| [代码与数学公式](./notes/code-and-math.md) | 核对原码含答案提示，复制 LaTeX、Markdown、公式图片和含公式的段落 |
| [Mermaid 图集](./notes/mermaid-gallery.md) | 缩放、平移、展开，复制图片和源码，下载 SVG 或 PNG，查看错误提示 |
| [阅读笔记](./notes/reading-notes.md#下次从这里继续) | 从相对链接直达章节，返回欢迎页查看[本地图片](#文档之间也能连起来) |
| [标注与复习](./notes/annotations-and-cloze.md) | 高亮、批注、筛选与隐藏，挖空自测、重练错项、重新关联原文 |
| [学习数据备份](./notes/learning-backup.md) | 导出 JSON 和 Markdown，预览差异，选择恢复范围，处理冲突、核对报告和撤销 |
| [自动更新与多窗口](./notes/live-update.md) | 试排中重试读取源文，修改副本并保存，检查进度保存提示、续读位置、新文件和两个窗口的收藏状态 |
| [快捷操作](./notes/shortcuts.md) | 按 `Ctrl + /` 查看全部修饰键快捷键一览，在窄屏通过「更多文档操作」使用外部编辑、一键切主题与查看统计，用拼音查操作、用键盘搜索文档、执行命令和关闭弹窗 |

## 一份源文件，就够了

平时继续使用熟悉的编辑器或 AI 工具修改 Markdown。**无需再生成 HTML**，也不用把文档复制进阅读器。

阅读器只读取你添加的文件夹。主题偏好与阅读进度单独保存在本地，源文档保持原样。

## 找到适合自己的颜色

左下角的「阅读外观」可以分别调整页面明暗、强调颜色和正文字号。

| 设置 | 可选项 | 默认值 |
| --- | --- | --- |
| 页面明暗 | 浅色、深色、跟随系统 | 浅色 |
| 强调颜色 | 靛蓝、紫藤、琥珀、玫瑰、石墨 | 靛蓝 |
| 正文字号 | 16–24 px | 18 px |

正文始终使用清晰的中性色，强调颜色主要应用于链接、当前目录与按钮。

## 从阅读到理解

目录会跟随当前章节。用 **Ctrl+F** 可以查找正文中的关键词，按 Enter 或 Shift + Enter 跳转结果。

- [x] 把 Markdown 文件夹添加到左侧文档库
- [x] 选择自己喜欢的主题
- [ ] 开始阅读第一篇手册

### 看一个流程

```mermaid
flowchart LR
    A[生成手册] --> B[保存 Markdown]
    B --> C[阅读器自动更新]
    C --> D[继续阅读]
```

图形组件随应用保存在本地，安装好项目依赖后，断网也能查看 Mermaid 图。

### 保留可复制的代码

```javascript
const reading = {
  source: 'Markdown',
  theme: 'blue',
  progress: 'saved'
};
console.log(reading);
```

每个代码块右上角都有复制按钮，代码内容不会被改写。

## 文档之间，也能连起来

打开[子目录中的阅读笔记](./notes/reading-notes.md#下次从这里继续)，检查相对链接与章节跳转。

![本地示意图](./assets/reading.svg)

## 下次打开，接着读

滚动到某个章节，稍作停留后关闭页面。再次打开阅读器时，会恢复上次的文档和位置。

原文更新后优先按照段落文字恢复位置；段落已经被修改时，再回退到章节或阅读比例。大幅改写后的位置可能需要手动调整。

## 内容越来越多，也有秩序

文档保留原有文件夹结构。左侧搜索框按照文件名和相对路径筛选，不要求额外填写标签。

试着在左侧输入 `introduction`，通过目录区分 [Java 入门](./scenarios/java/introduction.md) 与 [Python 入门](./scenarios/python/introduction.md)。文档库筛选只匹配文件名和路径，查找正文请使用 Ctrl + F。
