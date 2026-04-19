# Browser Test Toolkit

Simple Playwright toolkit for testing any website in a browser.

## Change this first

To run tests on your own site, update:

- `test.settings.json` -> `baseURL`

Example:

```json
{
  "baseURL": "https://your-site.com"
}
```

## 1) Install

```bash
npm install
npx playwright install
```

## 2) Set your website URL

Edit `test.settings.json`:

```json
{
  "baseURL": "https://your-site.com"
}
```

Or override per terminal session:

```bash
export BASE_URL="https://your-site.com"
```

## 3) Add tests

Put your `.spec.js` files in `tests/`.

Example:
- `tests/01-login.spec.js`
- `tests/02-smoke.spec.js`

## 4) Run tests

### Visual GUI (recommended)
```bash
npm run visual
```

### Terminal
```bash
npm run test
```

## Useful commands

```bash
# Playwright
npm run test
npm run test:headed
npm run test:list

# Visual modes
npm run visual
npm run visual:diagnose
npm run visual:web
npm run visual:desktop
npm run visual:terminal

# Helpers
npm run case      # generate a new test in tests/
npm run selector  # selector helper
npm run fix       # fix helper
npm run apply     # apply fix output
```

## Files used by helper commands

- `create test/testcase-input.md` -> `create test/testcase-output.md`
- `selector-input.md` -> `selector-output.md`
- `fix-input.md` -> `fix-output.md`
