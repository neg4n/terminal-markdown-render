---
'terminal-markdown-render': patch
---

Code colours, diagrams and saves no longer wait for the page's images. Before, a document with a slow or remote image, such as a README with badges, showed plain code until every image had loaded, and a save made in that time showed only after it. Now the colours arrive a few milliseconds after the page shows.
