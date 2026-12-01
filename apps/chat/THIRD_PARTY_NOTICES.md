# Third-party notices

The Tallis chat (cut down from the Tallis workspace) adapts navigation, pane, focus-preservation, transcript-scrolling, connection-state, file-list, memory and routine interaction patterns from QM revision `adf81a4ce21a8088124a34519116272fc0c33775`.

QM is MIT licensed:

Copyright (c) 2026 QM contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Production dependencies are pinned with integrity hashes in the repository's `pnpm-lock.yaml`:

| Package | Version | License |
| --- | --- | --- |
| `lit` | 3.3.3 | BSD-3-Clause |
| `@lit/reactive-element` | 2.1.2 | BSD-3-Clause |
| `lit-element` | 4.2.2 | BSD-3-Clause |
| `lit-html` | 3.3.3 | BSD-3-Clause |
| `@types/trusted-types` | 2.0.7 | MIT |
| `lucide` | 0.544.0 | ISC |
| `@rrweb/record` (with `rrweb`, `rrweb-snapshot`, `rrdom`, `@rrweb/types`, `@rrweb/utils`) | 2.1.6 | MIT |
| `mitt` | 3.0.1 | MIT |
| `@xstate/fsm` | 1.6.5 | MIT |
| `base64-arraybuffer` | 1.0.2 | MIT |
| `postcss` (via `rrweb-snapshot`) | 8.5.28 | MIT |

The session recorder (`src/recorder.ts`, loaded only when the cell's config says `recordSessions: true`) is a
separate chunk built from `@rrweb/record`. The operator's replay page (`scripts/tester.sh replay`) inlines
`rrweb-player` 2.1.6 (MIT, a devDependency; it bundles `@rrweb/replay`, `@rrweb/packer` and `fflate`, MIT)
from this package's `node_modules`; it is never served by the cell. rrweb is Copyright (c) 2018 Contributors
(https://github.com/rrweb-io/rrweb), MIT licensed (the text above).

The complete dependency license texts are retained in each installed npm package. The production bundle contains the Lit and Lucide code selected by the imports.

Lucide ISC notice:

Copyright (c) Lucide Contributors

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
