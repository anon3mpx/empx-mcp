# Development

Notes for building and testing `empx-mcp` from a local checkout. This file is not included in the published npm package.

## Build & test

```bash
npm install
npm run build
npm test
```

## Run from a local checkout

Point your MCP client at the built CLI:

```json
{
  "mcpServers": {
    "empx": {
      "command": "node",
      "args": ["/absolute/path/to/empx-mcp/dist/cli.js"],
      "env": {
        "EMPX_API_KEY": "empx_...",
        "EMPX_V2_API_URL": "http://localhost:8787",
        "EMPX_MAX_TIER": "1"
      }
    }
  }
}
```

## Release checks

```bash
npm run clean
npm run typecheck:test
npm run build
npm test
npm run lint
npm run format:check
npm audit --omit=dev
npm pack --dry-run
```

`npm pack --dry-run` verifies that only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`, `docs/V2-MIGRATION.md`, and `package.json` are included in the tarball.

Do not run `npm audit fix --omit=dev` (it removes devDependencies such as TypeScript and `tsx`); use `npm audit fix` or re-run `npm install`.
