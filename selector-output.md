# Selector Suggestion

- Primary selector: `css=p.pb-2.text-\[50px\].text-center.lg\:text-left:visible`

- Intent: wait for element visible

## Selector Ranking
- Priority order used by this tool: `id` -> `data-*` -> stable classes -> text -> generic tag
1. `css=p.pb-2.text-\[50px\].text-center.lg\:text-left:visible` (Rank 1) - Top-layer selector for visibility checks on the rendered container.
2. `xpath=//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or self::p or self::div or self::span][contains(normalize-space(.), "Kane Pereira 🧙‍♂️")]` (Rank 0) - Tag-agnostic text selector for confirmation messages when final render tag can vary.
3. `css=p:has-text("Kane Pereira 🧙‍♂️"):visible` (Rank 1) - Visible heading/message selector using stable text snippet.
4. `css=p:has-text("Kane Pereira 🧙‍♂️")` (Rank 2) - Heading/message selector using stable text snippet.
5. `css=p.pb-2.text-\[50px\].text-center.lg\:text-left` (Rank 3) - Stable class combination when id/data attributes are unavailable.

## Copy/Paste Examples
```js
await h.waitForElementVisible(page, `css=p.pb-2.text-\[50px\].text-center.lg\:text-left:visible`, "10000", vars);
```
