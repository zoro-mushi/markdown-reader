# Mermaid 图形示例

用于检查 Mermaid 在不同尺寸、中文长标签与深浅模式下的显示效果。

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

## 语法错误

```mermaid
flowchart LR
    A[缺少箭头目标] -->
```
