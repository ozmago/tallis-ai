# Third-party notices for @tallis/browser

Code in this package adapted from other projects. Each adapted function carries a one-line comment naming
its source. Both projects are licensed under the Apache License, Version 2.0; the adapted code is used under
that license, and our changes are described here and next to each function (the license's section 4b).

The full license text, as each project ships it (byte for byte, from the commits below):

- `LICENSES/Apache-2.0-playwright.txt`: Playwright's LICENSE (Apache-2.0, with its copyright appendix).
- `LICENSES/Apache-2.0-agent-browser.txt`: agent-browser's LICENSE (Apache-2.0, with its copyright appendix).
- `LICENSES/NOTICE-playwright.txt`: Playwright's NOTICE file (the license's section 4d); agent-browser ships none.

## Microsoft Playwright

- Source: https://github.com/microsoft/playwright, tag v1.63.0 (commit 1b025d7e20a026371cd5f98ba0cdce48892737c8),
  the version from which the code below was adapted. The runtime dependency is now `playwright-core` 1.64.1.
- File: `packages/playwright-core/src/tools/backend/utils.ts`, function `waitForCompletion` (the Playwright MCP
  browser tools' wait after click and type).
- Adapted in: `src/wait.ts` (`waitForCompletion`): takes a Page instead of Playwright MCP's Tab; the settle,
  cap and load timeouts are options; the cap timer is cleared.
- Also followed, not copied: Playwright MCP returns a fresh page snapshot with every tool result, success or
  error (`packages/playwright-core/src/tools/backend/response.ts`, `setIncludeSnapshot`); `src/tools.ts`
  does the same for refusals (`withPage`, `withOutwardPage`).
- License: Apache-2.0 (`LICENSES/Apache-2.0-playwright.txt`). Copyright (c) Microsoft Corporation.

Playwright's NOTICE file (also `LICENSES/NOTICE-playwright.txt`):

```
Playwright
Copyright (c) Microsoft Corporation

This software contains code derived from the Puppeteer project (https://github.com/puppeteer/puppeteer),
available under the Apache 2.0 license (https://github.com/puppeteer/puppeteer/blob/master/LICENSE).
```

## Vercel agent-browser

- Source: https://github.com/vercel-labs/agent-browser, main at commit d01253d9db28d75080e36da3c1c31ef89454731e
  (2026-09-22, package version 0.38.1).
- File: `cli/src/native/element.rs`, function `find_node_id_by_role_name` (a stale ref is found again in a
  fresh accessibility tree by its role and exact name).
- Adapted in: `src/tools.ts` (`PageTools.sameNodeByRoleName`), from Rust to TypeScript: exactly one match or
  none (no nth), and only when it is the same node the model saw, on the same generation and safety frame.
- License: Apache-2.0 (`LICENSES/Apache-2.0-agent-browser.txt`). Copyright 2025 Vercel Inc.
