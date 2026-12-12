---
title: Mixed "document"
tags: [render, cache]
---

# Mixed document :tada:

Some *prose* with `inline <code>` & an emoji :rocket: and a formula $e^{i\pi} + 1 = 0$, a price of $5,
and a note[^first] plus another[^second].

## Code with a language

```js
const greeting = "hello <world>";
function add(a, b) {
  return a + b; // 'sum' & more
}
```

```js
const greeting = "hello <world>";
function add(a, b) {
  return a + b; // 'sum' & more
}
```

## Code without a language

```
plain <text> & "quotes"
```

```text
also plain
```

```python
def emoji():
    return "😀 <b>"  # astral & stuff
```

## Diff

```diff
diff --git a/x.js b/x.js
--- a/x.js
+++ b/x.js
@@ -1,2 +1,2 @@
-old & <gone>
+new "line"
 same
```

## Math

$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$

Inline display $$\sum_{n=1}^\infty \frac{1}{n^2}$$ and $`a < b`$.

```math
\sqrt{2}
```

## Raw HTML

<details><summary>More <b>bold</b></summary>

Hidden <kbd>Ctrl</kbd> text with <span onclick="x()" id="tmr.evil">a span</span>.

</details>

<script>alert(1)</script>

<!--line:5-->

> [!WARNING]
> Careful with `this` & that :warning:.

| Name | Value |
| :--- | ----: |
| `a`  | 1 <br> 2 |
| **b** | $x^2$ |

```mermaid
graph TD
  A --> B
```

```mermaid
graph TD
  bad
```

### Heading `code` & <em>html</em>

- item one
- [x] done
- [ ] todo

  ```js
  nested(1);
  ```

[^first]: The first note with :smile: and $y$.
[^second]: The second note.
