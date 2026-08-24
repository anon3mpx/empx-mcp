# To-Do

## Positions / getPositions

- Keep `getPositions` out of the active MCP tool surface until `empx-swap-sdk`
  publishes the positions discovery implementation.
- Once the SDK exposes positions, add the MCP tool as a thin wrapper around the
  SDK-owned implementation or a cross-chain Partner API wrapper backed by that SDK.
- Do not duplicate positions engine logic in `empx-mcp`; this repository should
  remain transport and tool wiring only.
