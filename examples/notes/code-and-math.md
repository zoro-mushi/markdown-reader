# 代码高亮与数学公式示例

点击代码块右上角的「复制」，粘贴到纯文本编辑器，检查缩进及空行。切换深色模式，观察关键字与注释的配色。

复制成功后，按钮会短暂显示结果。在下面的 JavaScript 代码中选一个变量名做挖空，再进入自由复习。看到「复制原码（含答案）」时，复制会保留原始代码中的答案。想继续自测就先别复制。

## 如何复制公式

- 悬停或点按公式，或按 Tab 聚焦后按 Enter。主按钮显示「已复制 LaTeX」时，结果不带美元符号。
- 点右侧箭头，选 Markdown 或 PNG 图片。试试下面的矩阵，粘贴图片时应保留完整的两侧括号。
- 选中包含行内公式的一整句话，按 Ctrl + C。粘贴到文本编辑器后，公式应只出现一次，带有 Markdown 定界符。

## 代码高亮

### JavaScript

```js
export function fibonacci(n) {
  const memo = new Map([[0, 0], [1, 1]]);
  for (let i = 2; i <= n; i++) {
    memo.set(i, memo.get(i - 1) + memo.get(i - 2));
  }
  return memo.get(n) ?? 0;
}
```

### Python

```python
from dataclasses import dataclass

@dataclass
class Note:
    title: str
    words: int = 0

    def summary(self) -> str:
        return f"{self.title} ({self.words} 字)"
```

### 未指定语言

```
普通文本代码块保持等宽纯文本显示，不强行着色。
```

## 数学公式

行内公式：质能方程 $E = mc^2$，以及欧拉恒等式 $e^{i\pi} + 1 = 0$。括号语法同样支持：\(a^2 + b^2 = c^2\)。

价格文本不会被误识别为公式：这本书标价 $100 和 $200；行内代码 `$a + b$` 也保持原样。

块级公式（正态分布概率密度）：

$$
f(x) = \frac{1}{\sigma\sqrt{2\pi}} \exp\left(-\frac{(x - \mu)^2}{2\sigma^2}\right)
$$

矩阵示例：

\[
\mathbf{A} = \begin{pmatrix}
1 & 2 & 3 \\
0 & 4 & 5 \\
0 & 0 & 6
\end{pmatrix}
\]

宽公式支持横向滚动：

$$
S_n = a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11} + a_{12} + \sum_{k=1}^{n} \frac{1}{k^2} = \frac{\pi^2}{6}
$$

## 公式与文字混合复制

一辆车以速度 $v$ 匀速行驶，经过时间 $t$ 之后，路程为 $s = vt$。

再试试[表格里的公式](./table-playground.md)，对照复制单个公式与整张表格的结果。

## 异常公式容错

错误命令不会中断阅读：$\unknowncommand{x}$。

[返回体验首页](../welcome.md)
