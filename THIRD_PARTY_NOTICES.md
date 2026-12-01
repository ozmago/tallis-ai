# Source and notices

Tallis-owned code is available under [AGPL-3.0-only](LICENSE). The following notices apply to material adapted or copied from other projects.

| Material in this source tree | Origin | License and notices |
| --- | --- | --- |
| Chat navigation, panes and interaction patterns | [QM revision adf81a4](https://github.com/yc-software/qm/tree/adf81a4ce21a8088124a34519116272fc0c33775) | [Upstream MIT license](LICENSES/QM-LICENSE) and [chat attributions](apps/chat/THIRD_PARTY_NOTICES.md) |
| Agent web tools and mail content helpers | [OpenClaw revision 0042f8a5](https://github.com/openclaw/openclaw/tree/0042f8a5) | [Upstream MIT license](LICENSES/OpenClaw-LICENSE), [upstream notices](LICENSES/OpenClaw-THIRD_PARTY_NOTICES.md), [agent modifications](packages/agent/NOTICE) and [mail modifications](packages/mail/NOTICE) |
| Browser timing and element selection | [Playwright](https://github.com/microsoft/playwright/tree/1b025d7e20a026371cd5f98ba0cdce48892737c8) and [agent-browser](https://github.com/vercel-labs/agent-browser/tree/d01253d9db28d75080e36da3c1c31ef89454731e) | [Attribution and modifications](packages/browser/THIRD_PARTY_NOTICES.md), [Playwright license](packages/browser/LICENSES/Apache-2.0-playwright.txt), [Playwright notice](packages/browser/LICENSES/NOTICE-playwright.txt) and [agent-browser license](packages/browser/LICENSES/Apache-2.0-agent-browser.txt) |
| Lucide and Feather icons used by the chat build | [Lucide npm package, version 0.544.0](https://registry.npmjs.org/lucide/-/lucide-0.544.0.tgz) | [Complete ISC and MIT notices](LICENSES/Lucide-LICENSE) |

Building the source downloads the JavaScript packages in the lockfiles and the components listed in the cell image recipe. Their notices accompany those downloads. The archive contains source files, dependency manifests and lockfiles. The cell image and the built web bundle are produced on the operator’s machine.
