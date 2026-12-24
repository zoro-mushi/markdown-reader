# Mermaid 图形示例

先把小图放大，再点「复制图片」。粘贴到支持图片的笔记或聊天输入框，确认拿到的是完整 PNG。按钮上的「已复制 PNG」表示写入成功。生成时间稍长会显示「处理中…」，无需重复点击。缩放和滚动只影响阅读视图。点击右侧箭头可复制 Mermaid 源码，或下载 SVG、PNG。如果浏览器拒绝剪贴板权限，可改用下载。

> 键盘练习：用 Tab 聚焦图形，按 + 或 - 调整比例，0 适应宽度，1 回到原始大小。点击「展开」查看大图。试试切换明暗主题再复制。

## 小图

```mermaid
flowchart LR
    A[打开] --> B[阅读]
```

## 中文长标签

```mermaid
flowchart LR
    A[从本地文件夹读取 Markdown 文档并建立索引] --> B{文档是否包含 Mermaid 代码块？}
    B -- 包含 --> C[按需加载本地图形组件并逐个渲染]
    B -- 不包含 --> D[直接显示正文与目录]
    C --> E[恢复上次阅读位置，继续阅读]
    D --> E
```

## 竖向长图

```mermaid
flowchart TD
    S([开始]) --> A[选择文件夹]
    A --> B[扫描子目录]
    B --> C[解析标题与目录]
    C --> D[渲染正文]
    D --> E[渲染图形]
    E --> F[恢复阅读位置]
    F --> G[记录阅读进度]
    G --> H[监听源文件变化]
    H --> I{文件是否更新？}
    I -- 是 --> C
    I -- 否 --> J([继续阅读])
```

## 时序图

```mermaid
sequenceDiagram
    participant 读者
    participant 阅读器
    participant 本地服务
    读者->>阅读器: 打开文档
    阅读器->>本地服务: 请求文档内容
    本地服务-->>阅读器: 返回 HTML 与目录
    阅读器-->>读者: 显示正文与图形
```

## 横向长图

滚动到右侧再复制，检查图片中首尾两个节点是否都在。

```mermaid
flowchart LR
    A[收到订单] --> B[核对库存] --> C[打印取餐号] --> D[排队等候] --> E[磨豆] --> F[萃取咖啡] --> G[加入牛奶] --> H[封杯] --> I[核对取餐号] --> J[交付顾客]
```

## 类图

```mermaid
classDiagram
    class Notebook {
        +String title
        +addNote()
    }
    class Note {
        +String text
    }
    Notebook "1" *-- "*" Note
```

## 状态图

```mermaid
stateDiagram-v2
    [*] --> 待阅读
    待阅读 --> 阅读中
    阅读中 --> 待复习
    待复习 --> 阅读中
    待复习 --> 已掌握
    已掌握 --> [*]
```

## 实体关系图

```mermaid
erDiagram
    DOCUMENT ||--o{ NOTE : contains
    DOCUMENT {
        string id PK
        string title
    }
    NOTE {
        string id PK
        string quote
    }
```

## 甘特图

```mermaid
gantt
    title 一周阅读安排
    dateFormat YYYY-MM-DD
    axisFormat %m-%d
    section 学习
    初读 :a, 2026-12-21, 2d
    做笔记 :b, after a, 2d
    复习 :after b, 1d
```

## 思维导图

```mermaid
mindmap
  root((阅读))
    理解
      标注
      批注
    回忆
      挖空
      重练
```

## 语法错误

下面故意省略了箭头终点。此处应提示渲染失败，图片操作不可用，但仍可从下拉菜单复制源码。其他图形应保持正常。

```mermaid
flowchart LR
    A[缺少箭头目标] -->
```

[返回体验首页](../welcome.md)
