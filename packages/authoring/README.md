# @pylons/authoring

Private `0.0.0` rehearsal only. Not a workspace package or a registry release.

Use `definePlugin` and `defineService` from `@pylons/authoring` only in
author entries checked with TypeScript `noEmit` and `allowImportingTsExtensions`.
The root provides declarations, **not runtime helpers**. Never execute or
bundle the entry.

In build tooling, import `extract`, `generate` or `generateWithClients` from
`@pylons/authoring/compiler` and pass the absolute path to a trusted entry.
The compiler reads source without evaluating the entry. It does not authorize
plugins or validate runtime payloads.

See `docs/authoring.md` in the Pylons repository for the supported syntax,
limits and offline rehearsal. MIT licensed; see LICENSE.
