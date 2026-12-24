import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { checkBoundaries } from './check-boundaries.mjs';

async function fixture(t, source, dependencies = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'recto-boundaries-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'apps'));
  await mkdir(join(directory, 'packages/example/src'), { recursive: true });
  await writeFile(
    join(directory, 'packages/example/package.json'),
    JSON.stringify({ name: '@recto/example', dependencies }),
  );
  await writeFile(join(directory, 'packages/example/src/index.ts'), source);
  return pathToFileURL(`${directory}/`);
}

for (const source of [
  "import '@recto/core';",
  "import { value } from '@recto/core';",
  "import type { Value } from '@recto/core';",
  "import { type Value } from '@recto/core';",
  "export { value } from '@recto/core';",
  "export type { Value } from '@recto/core';",
  "export * from '@recto/core';",
  "const load = () => import('@recto/core');",
  "type Value = import('@recto/core').Value;",
]) {
  test(`checks dependency declarations for ${source}`, async (t) => {
    const root = await fixture(t, source);
    assert.deepEqual((await checkBoundaries(root)).failures, [
      'packages/example/src/index.ts imports undeclared workspace dependency @recto/core',
    ]);
    await writeFile(
      new URL('packages/example/package.json', root),
      JSON.stringify({ name: '@recto/example', dependencies: { '@recto/core': 'workspace:*' } }),
    );
    assert.deepEqual((await checkBoundaries(root)).failures, []);
  });
}

test('rejects private imports and re-exports, including side-effect and type imports', async (t) => {
  const root = await fixture(t, "import '@recto/core/init'; export type { Value } from '@recto/core/types';", {
    '@recto/core': 'workspace:*',
  });
  assert.deepEqual((await checkBoundaries(root)).failures, [
    'packages/example/src/index.ts imports private implementation @recto/core/init',
    'packages/example/src/index.ts imports private implementation @recto/core/types',
  ]);
});

test('reports unused declarations without counting comments or strings as imports', async (t) => {
  const root = await fixture(
    t,
    `// import '@recto/core';
/* export * from '@recto/core'; */
const text = "import('@recto/core')";`,
    { '@recto/core': 'workspace:*', external: '*' },
  );
  assert.deepEqual((await checkBoundaries(root)).failures, [
    '@recto/example declares unused workspace dependency @recto/core',
  ]);
});

test('counts imports in nested sources and declarations in every dependency section', async (t) => {
  const root = await fixture(t, '');
  await mkdir(new URL('packages/example/src/nested/', root));
  await writeFile(new URL('packages/example/src/nested/types.d.ts', root), "export type { Value } from '@recto/core';");
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    await writeFile(
      new URL('packages/example/package.json', root),
      JSON.stringify({
        name: '@recto/example',
        [section]: { '@recto/core': 'workspace:*', '@recto/unused': 'workspace:*' },
      }),
    );
    assert.deepEqual((await checkBoundaries(root)).failures, [
      '@recto/example declares unused workspace dependency @recto/unused',
    ]);
  }
});

test('includes side-effect imports and re-exports in cycle detection', async (t) => {
  const root = await fixture(t, "import '@recto/core';", { '@recto/core': 'workspace:*' });
  await mkdir(new URL('packages/core/src/', root), { recursive: true });
  await writeFile(
    new URL('packages/core/package.json', root),
    JSON.stringify({ name: '@recto/core', dependencies: { '@recto/example': 'workspace:*' } }),
  );
  await writeFile(new URL('packages/core/src/index.ts', root), "export * from '@recto/example';");
  assert.ok(
    (await checkBoundaries(root)).failures.some((failure) => failure.startsWith('Workspace dependency cycle:')),
  );
});
