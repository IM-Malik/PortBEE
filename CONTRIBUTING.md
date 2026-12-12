# Contributing to PortBee

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug or asking for something

[Open an issue](https://github.com/IM-Malik/PortBEE/issues) and say:

- what you did, what you expected, and what happened instead;
- your PortBee version (Settings → Updates) and the device type, if a device is involved.

Leave out passwords, keys, real addresses and configs. For a **security** problem, don't open an
issue: see [SECURITY.md](SECURITY.md).

## Pull requests

- For anything bigger than a small fix, open an issue first, so we can agree on the change before
  you spend time on it.
- Keep each pull request to one change, and say what it does and how you tested it.
- Before you send it, these must all pass: `npm test`, `npx tsc --noEmit`, `npm run lint`,
  `npm run build` and `npx prettier --check .`.
- Words in the app follow [STYLE.md](STYLE.md): plain language, and tool names in Title Case.

## Your contribution and the license

PortBee is under the [Elastic License 2.0](LICENSE), and its paid editions are sold with license
keys. By sending a pull request, you confirm that the work is yours to give, and you agree that
it's licensed under the Elastic License 2.0 and may also be used by PortBee's maintainer under
other terms, including in the paid editions.
