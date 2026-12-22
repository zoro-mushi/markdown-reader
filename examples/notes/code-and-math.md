# 代码高亮与数学公式示例

用于检查代码语法高亮、深浅模式配色和 KaTeX 离线公式渲染。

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

## 异常公式容错

错误命令不会中断阅读：$\unknowncommand{x}$。
