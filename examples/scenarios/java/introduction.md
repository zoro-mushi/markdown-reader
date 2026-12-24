# Java 入门：用队列排号

这份文件叫 `introduction.md`，位于 java 目录。试着给它加星标，与 [Python 同名笔记](../python/introduction.md) 对照。

```java
Queue<String> orders = new ArrayDeque<>();
orders.offer("拿铁");
orders.offer("美式");
System.out.println(orders.poll());
```

先入先出的队列会先取出“拿铁”。继续阅读[线程池的工作队列](../../notes/annotations-and-cloze.md)。

[返回体验首页](../../welcome.md)
