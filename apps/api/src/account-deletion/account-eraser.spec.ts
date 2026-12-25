import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { COLLECTIONS } from './account-eraser';

const src = join(__dirname, '..');

it('knows every collection the server keeps, so that nothing is left of a deleted account', () => {
  const kept = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .flatMap((file) => [
      ...readFileSync(join(src, file), 'utf8').matchAll(/@Schema\(\{ collection: '(\w+)'/g),
    ])
    .map((match) => match[1]);
  expect(kept.length).toBeGreaterThan(9);
  expect([...kept].sort()).toEqual(Object.values(COLLECTIONS).sort());
});
