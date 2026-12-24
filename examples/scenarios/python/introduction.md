# Python 入门：按顺序取出订单

这是 python 目录中的 `introduction.md`。将它与 [Java 同名笔记](../java/introduction.md) 一起收藏，再在收藏列表搜索 python。

```python
from collections import deque

orders = deque(["拿铁", "美式"])
print(orders.popleft())
```

队列两端都可操作。这里从左端取出“拿铁”，还剩“美式”。[回到标签管理练习](../../notes/reading-workspace.md)。

[返回体验首页](../../welcome.md)
