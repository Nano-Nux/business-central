import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../lib/api.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { listMerchants, listUsers, listShops } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

for (const [name, load, path, merchant] of [
  ['merchants', () => listMerchants('token'), '/admin/merchants', undefined],
  ['users', () => listUsers('token', 'merchant'), '/users', 'merchant'],
  ['shops', () => listShops('token', 'merchant'), '/shops', 'merchant'],
]) {
  test(`loads every page of ${name} in tenant scope`, async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      const parsed = new URL(url);
      calls.push(parsed.searchParams.get('page_index'));
      assert.equal(parsed.pathname, `/api/v1${path}`);
      assert.equal(parsed.searchParams.get('page_size'), '100');
      if (merchant) assert.equal(options.headers.get('X-Merchant-ID'), merchant);
      const index = Number(parsed.searchParams.get('page_index'));
      return Response.json({ data: [{ id: `item-${index}` }], meta: { total: 2, total_pages: 2 } });
    };
    const result = await load();
    assert.deepEqual(calls, ['0', '1']);
    assert.deepEqual(result.data.map(item => item.id), ['item-0', 'item-1']);
    assert.deepEqual(result.meta, { total: 2, total_pages: 2 });
  });
}

test('does not return a partial collection when a later page fails', async () => {
  globalThis.fetch = async (url) => {
    const index = Number(new URL(url).searchParams.get('page_index'));
    return index === 0
      ? Response.json({ data: [{ id: 'first' }], meta: { total: 2, total_pages: 2 } })
      : Response.json({ error: { message: 'unavailable' } }, { status: 503 });
  };
  await assert.rejects(listMerchants('token'), /unavailable/);
});
