import assert from 'node:assert/strict';
import test from 'node:test';

import { createEmpxMcpServer } from '../index.js';

test('package entrypoint exports the MCP server factory', () => {
  assert.equal(typeof createEmpxMcpServer, 'function');
});
