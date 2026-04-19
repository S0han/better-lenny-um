# Create Test

This folder is used by `npm run case` to generate new test files from plain-English steps.

## Workflow

1. Edit `testcase-input.md`
2. Run `npm run case`
3. Open `testcase-output.md` to review the generated code and destination file in `tests/`

## Input Tips

- Keep one action per line under `## Instructions`
- Use friendly step language; parser is tolerant
- Preferred patterns:
  - `open /`
  - `click css=...`
  - `type css=... | value`
  - `wait for element visible css=... | 10000`
