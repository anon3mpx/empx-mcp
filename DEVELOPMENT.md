# Development

Notes for working on `empx-mcp` from a checkout. This file is not in the
published package (`package.json` `files`), unlike `README.md`.

## Build

```bash
npm install
npm run build
```

## Run an unpublished build

Point the MCP client command at the built CLI in your checkout:

```json
{
  "mcpServers": {
    "empx": {
      "command": "node",
      "args": ["/absolute/path/to/empx-mcp/dist/cli.js"],
      "env": {
        "EMPX_API_KEY": "empx_...",
        "EMPX_API_URL": "http://localhost:8787",
        "EMPX_AGENT_ID": "local-agent"
      }
    }
  }
}
```

## Run against the V2 API

```json
"env": {
  "EMPX_API_MODE": "v2",
  "EMPX_V2_API_URL": "http://localhost:8787",
  "EMPX_MAX_TIER": "1",
  "EMPX_API_KEY": "empx_..."
}
```

V2 code lives in `src/v2/` (client, plan and journey checks, mesh view, schemas, prompts) and
`src/tools/v2*.ts` (handlers). V1 files are not touched by it; `src/v2/v1Unchanged.test.ts` pins the
v1 tool list to the `develop` branch.

## V2 fixtures

Two sets of fixtures in `src/v2/fixtures/` come from the V2 repository (the `cross-chain` repository, `empx-core`). Tests
never read that repository at run time.

- `openapi.yaml` is a byte-for-byte copy of `empx-core/docs/integrators/openapi.yaml`;
  `openapi.json` is the same document parsed (so tests need no YAML parser);
  `openapi.source.json` records the commit and sha256. `golden.test.ts` fails if the YAML and its record
  disagree. To refresh: copy the new file, regenerate the JSON with the V2 repo's `yaml` package, update
  the record, run `contract.test.ts` and read what changed.
- `golden-vectors.json` holds plan hashes, journey-quote hashes and tamper refusals produced by running
  V2's own `core-types` (`plan.ts`, `journeyQuote.ts`) read-only, with the cross-chain commit in `source`.
  Regenerate it with a throwaway script run from outside the repo (for example with the V2 checkout's
  `tsx`, importing `core-types/src/plan.ts` and `journeyQuote.ts` by path) and never commit that script.
  Do it only from a reviewed cross-chain commit. A change in `golden.test.ts` means the V2 algorithm moved:
  port it, do not edit the vectors.

`testFixtures.ts` and `tools/v2TestHarness.ts` build plans with the same code under test, so they
prove behaviour, not agreement with V2; the golden vectors prove agreement.

## Test and release checks

```bash
npm run clean
npm run typecheck:test
npm run build
npm test
```

Useful checks before release:

```bash
npm audit --omit=dev
npm outdated --omit=dev
npm pack --dry-run
```

`npm pack --dry-run` runs `prepack` (`npm run build`) and should include
production `dist` files (including `dist/cli.js`), `README.md`, `LICENSE`,
`CHANGELOG.md`, the spec, and package metadata. Source tests and this file
should not be published.

Do not run `npm audit fix --omit=dev`: it removes TypeScript and tsx from
`node_modules`. Use plain `npm audit fix`, or run `npm install` afterwards.
