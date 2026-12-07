import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return path.endsWith(join('v2', 'fixtures')) ? [] : sources(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

test('no Partner API code remains', () => {
  for (const file of sources('src')) {
    const text = readFileSync(file, 'utf8');
    for (const needle of ['/partner/v1', 'partnerApiPost', 'withAgentId']) {
      assert.equal(text.includes(needle), false, `${file} still mentions ${needle}`);
    }
  }
});
