import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_SCHEMAS } from './toolSchemas.js';

test('active MCP tool surface excludes getPositions until empx-swap-sdk publishes it', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, 'getPositions'), false);
});

test('active MCP tool surface includes production basket lifecycle tools', () => {
  for (const name of [
    'basketCapabilities',
    'basketStatus',
    'basketLegSubmitted',
    'basketLegRetry',
    'executeBasket',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, name), true, `${name} should be exposed`);
  }
});
