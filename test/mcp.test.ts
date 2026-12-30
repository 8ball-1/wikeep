import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { wiki } from './helpers.ts';

describe('AI connection', () => {
  let w: Awaited<ReturnType<typeof wiki>>, page: string, keys: Record<string, string>;
  before(async () => {
    w = await wiki();
    page = await w.page(w.owner, { title: 'Deploy guide', body: 'Run make deploy.\n\nThen check the graphs.' });
    keys = { read: await w.key(w.owner, 'read'), suggest: await w.key(w.owner, 'suggest'), write: await w.key(w.owner, 'write') };
  });
  after(() => w.stop());
  const connect = async (scope: string) => {
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${w.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${keys[scope]}` } } }) as any);
    return c;
  };
  const text = (r: any) => r.content[0].text as string;

  it('works with the official client library', async () => {
    const c = await connect('read');
    assert.deepEqual((await c.listTools()).tools.map((t) => t.name), ['search_pages', 'read_page', 'list_spaces', 'list_pages']);
    const found = text(await c.callTool({ name: 'search_pages', arguments: { query: 'deploy' } }));
    assert.match(found, new RegExp(`Deploy guide\\n  id: ${page}`));
    assert.match(text(await c.callTool({ name: 'read_page', arguments: { page_id: `${w.base}/p/${page}` } })), /Run make deploy/);
    assert.match(text(await c.callTool({ name: 'list_pages', arguments: { space_id: w.team } })), /- Deploy guide/);
    await c.close();
  });
  it('says when a list of pages is cut off, and lists one part of the tree', async () => {
    const c = await connect('read');
    const space = (await w.owner.post('/spaces', { name: 'Big' })).data.id as string;
    const list = async (more: object = {}) => { const r = await c.callTool({ name: 'list_pages', arguments: { space_id: space, ...more } }); return { lines: text(r).split('\n'), isError: r.isError }; };
    const add = (title: string, parent: string | null = null) => w.page(w.owner, { space, title, parent });
    const first = await add('First');
    const child = await add('Child', first);
    const grandchild = await add('Grandchild', child);
    for (let i = 4; i <= 999; i++) await add(`Page ${i}`);
    const last = await add('Last');
    const all = (await list()).lines;
    assert.equal(all.length, 1000);
    assert.deepEqual([...all.slice(0, 3), all.at(-1)], [`- First (${first})`, `  - Child (${child})`, `    - Grandchild (${grandchild})`, `- Last (${last})`]);

    const hidden = await add('Hidden');
    let cut = (await list()).lines;
    assert.deepEqual(cut.slice(0, 1000), all);
    assert.equal(cut.length, 1001);
    assert.match(cut.at(-1)!, /^\(1 more page is not shown\. Use search_pages/);
    const below = await add('Below', hidden);
    cut = (await list()).lines;
    assert.match(cut.at(-1)!, /^\(2 more pages are not shown\. Use search_pages/);

    assert.deepEqual((await list({ parent_id: hidden })).lines, [`- Below (${below})`]);
    assert.deepEqual((await list({ parent_id: `${w.base}/p/${first}` })).lines, [`- Child (${child})`, `  - Grandchild (${grandchild})`]);
    assert.deepEqual((await list({ parent_id: below })).lines, ['This page has no pages under it.']);
    for (const parent_id of [page, 'nonsense']) {
      const r = await list({ parent_id });
      assert.ok(r.isError && /must be a page in this space/.test(r.lines[0]!));
    }
    await c.close();
  });
  it('turns edits into suggestions for a suggest key', async () => {
    const c = await connect('suggest');
    const r = await c.callTool({ name: 'edit_page', arguments: { page_id: page, edits: [{ find: 'make deploy', replace: 'make release' }], note: 'New command' } });
    assert.match(text(r), /has not changed yet/);
    const p = (await w.owner.get(`/pages/${page}`)).data;
    assert.ok(p.body.includes('make deploy') && p.openSuggestions === 1);
    const [g] = (await w.owner.get('/care')).data.suggestions;
    assert.equal(g.via, 'ai');
    await w.owner.post(`/suggestions/${g.id}/accept`);
    assert.ok((await w.owner.get(`/pages/${page}`)).data.body.includes('make release'));
    assert.match(text(await c.callTool({ name: 'create_page', arguments: { space_id: w.team, title: 'New idea', markdown: 'Hi' } })), /suggestion/);
    assert.ok(!(await w.owner.get(`/spaces/${w.team}/tree`)).data.some((n: any) => n.title === 'New idea'));
    await c.close();
  });
  it('edits directly with a write key and marks the edit as AI', async () => {
    const c = await connect('write');
    const bad = await c.callTool({ name: 'edit_page', arguments: { page_id: page, edits: [{ find: 'not there', replace: 'x' }] } });
    assert.ok(bad.isError && /not on the page/.test(text(bad)));
    await c.callTool({ name: 'edit_page', arguments: { page_id: page, edits: [{ find: '', replace: 'Added.' }] } });
    const p = (await w.owner.get(`/pages/${page}`)).data;
    assert.ok(p.body.endsWith('\n\nAdded.') && p.updatedVia === 'ai');
    await c.close();
  });
  it('speaks the 2026-07-28 protocol', async () => {
    const V = '2026-07-28';
    const send = (method: string, params: object = {}, headers: Record<string, string> = {}) => fetch(`${w.base}/mcp`, {
      method: 'POST', headers: { authorization: `Bearer ${keys['read']}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': V, 'mcp-method': method, ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': headers['x-body-version'] ?? V, 'io.modelcontextprotocol/clientCapabilities': {} } } }),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const d = await send('server/discover');
    assert.ok(d.body.result.supportedVersions.includes(V) && d.body.result.resultType === 'complete');
    const l = await send('tools/list');
    assert.ok(l.body.result.ttlMs > 0 && l.body.result.cacheScope === 'private');
    const call = { name: 'search_pages', arguments: { query: 'graphs' } };
    assert.match((await send('tools/call', call, { 'mcp-name': 'search_pages' })).body.result.content[0].text, /Deploy guide/);
    assert.match((await send('tools/call', call, { 'mcp-name': `=?base64?${btoa('search_pages')}?=` })).body.result.content[0].text, /Deploy guide/);
    const wrong = await send('tools/call', call, { 'mcp-name': 'read_page' });
    assert.deepEqual([wrong.status, wrong.body.error.code], [400, -32020]);
    const old = await send('tools/list', {}, { 'mcp-protocol-version': '2099-01-01', 'x-body-version': '2099-01-01' });
    assert.deepEqual([old.status, old.body.error.code], [400, -32022]);
    const none = await send('nope/nope');
    assert.deepEqual([none.status, none.body.error.code], [404, -32601]);
  });
  it('refuses requests without a key, or from another website', async () => {
    assert.equal((await fetch(`${w.base}/mcp`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await w.owner.raw('/mcp', { method: 'POST', body: '{}' })).status, 401, 'being signed in is not enough');
    assert.equal((await fetch(`${w.base}/mcp`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${keys['read']}`, origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(`${w.base}/mcp`)).status, 405);
  });
});
