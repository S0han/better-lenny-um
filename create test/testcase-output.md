# Test Case Builder Output
- Test name: `check light mode button`
- Created spec file: `tests/02-check-light-mode-button.spec.js`
- Explanation: check light mode button
## Input Instructions
```md
open https://www.thekaneologist.com/
click css=button.transition-transform
```
## Normalized Instructions
```md
open https://www.thekaneologist.com/
click css=button.transition-transform
```
## Generated Steps (helpers)
```js
await h.open(page, "https://www.thekaneologist.com/", vars);
await h.waitForElementVisible(page, "css=button.transition-transform", "10000", vars);
await h.click(page, "css=button.transition-transform", vars);
```
## Generated Spec (Written To File)
```js
const { test } = require("./utils/pcTest");
const h = require("./utils/playwrightHelpers");
/**
 * Explanation: check light mode button
 */
test.describe("Browser Test Suite", () => {
  test("check light mode button", async ({ page }) => {
    const vars = {};
    await h.open(page, "https://www.thekaneologist.com/", vars);
    await h.waitForElementVisible(page, "css=button.transition-transform", "10000", vars);
    await h.click(page, "css=button.transition-transform", vars);
  });
});
```