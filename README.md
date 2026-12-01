# Tallis

Tallis is a self-hosted browser agent for jobs you keep doing by hand. Give it a task in chat, sign in through its live browser when needed, and come back to a result you can inspect. Your Linux machine holds the browser session. Model calls use your own OpenRouter account.

**[Install Tallis on your server](SELF_HOSTING.md)** · [Try a browser job](#try-a-browser-job) · [Run the offline tests](#run-the-contributor-tests)

## Try a browser job

Suppose you’re upgrading a JavaScript project and want to know what to check before you change its dependencies. Once you’ve opened your first chat, paste this request:

> I’m upgrading Vite 6 to 7 and Vitest 3 to 4. Read https://v7.vite.dev/guide/migration and https://v4.vitest.dev/guide/migration.html. Follow the links you need. Give me a checklist for my Node version and test coverage configuration, with a source for each item. Flag anything that depends on my project settings.

You can check two details straight away. The Vite guide gives the required Node versions. The Vitest guide explains what to change if your config still sets `coverage.all`. For your next job, pick something you already do by hand and tell Tallis what you want to see when it’s finished. [Vite migration guide](https://v7.vite.dev/guide/migration) · [Vitest migration guide](https://v4.vitest.dev/guide/migration.html)

## What you need to run it

- A dedicated x86-64 Ubuntu 24.04 host or VM with administrative shell access. The tested VM had 4 GiB of RAM and 30 GiB of disk.
- An OpenRouter API key for one of the models listed in the [installation guide](SELF_HOSTING.md#start-your-cell). You pay the provider for model use.
- A browser on your phone or computer and an SSH connection to the host. This edition is for one user.

The [installation guide](SELF_HOSTING.md) walks you through building the app, starting the cell, opening chat, and checking that the conversation survives a restart. To try the code before setting up a host or API key, run the tests below.

## Run the contributor tests

From the repository root with Node.js 22.23.2 and npm, run:

```sh
npm test
```

The eight offline checks cover scheduled-job delivery and local signing identity. They need no dependency installation, model key or browser account. A successful run exits with status 0. For a change to either behavior, add a case alongside its existing test. For a chat change, also follow the [chat build instructions](SELF_HOSTING.md#build-the-chat).

## Help and contributions

The Tallis maintainers welcome setup reports and patches at [ops@tallis.works](mailto:ops@tallis.works). Include the source revision or archive digest, the first step that failed, and what you expected to see. Send security reports privately to the same address. Omit keys, login codes and account contents.

## License

Tallis-owned software uses [AGPL-3.0-only](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components and the [artwork terms](ARTWORK.md) for the name, character and icons.
