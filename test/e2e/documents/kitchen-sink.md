---
title: Kitchen sink
tags: [markdown, preview]
---

# Kitchen sink

A paragraph with **bold**, _italic_, `code` and a footnote.[^note]

```ts
export function greet(name: string): string {
  return `Hello, ${name}!`;
}
```

```mermaid
graph LR
  Draft --> Review --> Published
```

The area of a circle is $A = \pi r^2$, and

$$
\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}
$$

> [!NOTE]
> Alerts keep their colour.

> [!WARNING]
> So do warnings.

| Fruit  | Colour |
| ------ | ------ |
| Apple  | Red    |
| Banana | Yellow |

- [x] Write the tests
- [ ] Ship them

[^note]: Footnotes come last.
