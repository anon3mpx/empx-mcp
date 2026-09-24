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
