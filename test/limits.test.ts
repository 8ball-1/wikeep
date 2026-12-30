import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ZipReader } from '../src/server/zip.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Typist, type Who, until, wiki } from './helpers.ts';

type Wiki = Awaited<ReturnType<typeof wiki>>;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Listens to what a person's browser is told. */
async function listen(w: Wiki, who: Who) {
  const stop = new AbortController();
  const r = await who.raw('/api/stream', { signal: stop.signal });
  const got = { text: '', stop: () => stop.abort() };
  void (async () => { const d = new TextDecoder(); for await (const c of r.body as any) got.text += d.decode(c, { stream: true }); })().catch(() => {});
  void w;
  return got;
}

/**
 * Every page has a word of its own in its title, text, tag, file, comment and suggestion.
 * Then every person asks for everything there is to ask, and may only ever see the words of pages they can open.
 */
describe('pages that only some people can open or edit', () => {
  let w: Wiki;
  const who: Record<string, Who> = {};
  const ids: Record<string, string> = {};
  const pages: Record<string, { id: string; space: string; up: string | null; word: string; file: string }> = {};
  /** The rules of the test itself, worked out in the most plodding way there is. */
  const limits: Record<string, { closed: 1 | 2; people: Record<string, 'view' | 'edit'>; group?: 'view' | 'edit' }> = {};
  const inGroup = new Set(['mia']);
  const spaceLevel: Record<string, Record<string, number>> = {};
  const listed = (person: string, page: string) => { const l = limits[page]!; const r = [l.people[person], inGroup.has(person) ? l.group : undefined]; return r.includes('edit') ? 2 : r.includes('view') ? 1 : 0; };
  const chain = (page: string): string[] => { const p = pages[page]!; return p.up ? [page, ...chain(p.up)] : [page]; };
  const level = (person: string, page: string): number => {
    const base = spaceLevel[pages[page]!.space]![person] ?? 0;
    if (base === 0 || base === 3) return base;
    if (chain(page).some((a) => limits[a]?.closed === 2 && !listed(person, a))) return 0;
    const lock = chain(page).find((a) => limits[a]);
    return lock ? (listed(person, lock) === 2 ? 2 : 1) : base;
  };
  let n = 0;
  const add = async (key: string, space: string, up: string | null = null) => {
    const word = `zq${(++n).toString(36).padStart(2, '0')}${key.replace(/\W/g, '')}qz`;
    const id = await w.page(w.owner, { space, parent: up && pages[up]!.id, title: `Title ${word}`, body: `Text ${word}` });
    const file = (await (await w.owner.raw(`/api/pages/${id}/files?name=${word}.txt`, { method: 'POST', body: `file ${word}` })).json() as any).url;
    await w.owner.patch(`/pages/${id}`, { tags: [`tag-${word}`], reviewDays: 1, owner: ids['olga'] });
    await w.owner.post(`/pages/${id}/comments`, { body: `Comment ${word} @Noor Noone @Mia Member @Gus Guest @Adam Admin` });
    await w.owner.post(`/pages/${id}/suggestions`, { body: `Suggested ${word}` });
    pages[key] = { id, space, up, word, file };
  };
  const limit = async (key: string, closed: 1 | 2, people: Record<string, 'view' | 'edit'>, group?: 'view' | 'edit') => {
    limits[key] = { closed, people, group };
    const r = await w.owner.put(`/pages/${pages[key]!.id}/limits`, { closed, people: Object.entries(people).map(([p, role]) => ({ id: ids[p], role })), groups: group ? [{ id: ids['group'], role: group }] : [] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };

  before(async () => {
    w = await wiki();
    who['olga'] = w.owner;
    who['adam'] = await w.invite('Adam Admin', 'admin');
    who['mia'] = await w.invite('Mia Member');
    who['noor'] = await w.invite('Noor Noone');
    who['gus'] = await w.invite('Gus Guest', 'guest');
    for (const p of Object.keys(who)) ids[p] = await w.id(who[p]!);
    ids['group'] = (await w.owner.post('/groups', { name: 'HR' })).data.id;
    await w.owner.put(`/groups/${ids['group']}/people/${ids['mia']}`, { on: true });
    const [open, read, secret] = [w.team, (await w.owner.post('/spaces', { name: 'Read only', teamRole: 'view' })).data.id, (await w.owner.post('/spaces', { name: 'Private', private: true })).data.id];
    await w.owner.put(`/spaces/${open}/members/${ids['gus']}`, { role: 'edit' });
    await w.owner.put(`/spaces/${secret}/members/${ids['noor']}`, { role: 'edit' });
    spaceLevel[open] = { olga: 3, adam: 3, mia: 2, noor: 2, gus: 2 };
    spaceLevel[read] = { olga: 3, adam: 3, mia: 1, noor: 1 };
    spaceLevel[secret] = { olga: 3, noor: 2 };

    await add('plain', open);
    await add('hr', open);
    await add('hrInside', open, 'hr');
    await add('hrDeep', open, 'hrInside');
    await add('hrBoss', open, 'hr');
    await add('locked', open);
    await add('lockedInside', open, 'locked');
    await add('lockedOpenedUp', open, 'locked');
    await add('mine', open);
    await add('readPlain', read);
    await add('readForNoor', read);
    await add('readForNoorInside', read, 'readForNoor');
    await add('secretPlain', secret);
    await add('secretLimited', secret);
    await add('leftOver', open, 'plain');
    // Pages link to each other, so a link must not give anything away either.
    const all = Object.values(pages);
    for (const p of Object.values(pages)) await w.owner.put(`/pages/${p.id}/body`, { body: `Text ${p.word}\n\n${all.filter((x) => x !== p).map((x) => `[link](/p/${x.id}) [[Title ${x.word}]]`).join('\n')}` });

    await limit('hr', 2, {}, 'edit');
    await limit('hrBoss', 2, { gus: 'edit' }); // Gus is not in HR, so this must not let him in
    await limit('locked', 1, { noor: 'edit' });
    await limit('lockedOpenedUp', 1, { mia: 'edit' });
    await limit('mine', 2, { gus: 'view' });
    await limit('readForNoor', 1, { noor: 'edit' });
    await limit('secretLimited', 2, {});
    // One of each goes to the trash, too.
    await w.owner.del(`/pages/${pages['leftOver']!.id}`);
    delete pages['leftOver'];
  });
  after(() => w.stop());

  const opens = (person: string, page: string) => level(person, page) > 0;

  it('opens exactly the right pages for everyone, and lets exactly the right people edit', async () => {
    let checked = 0;
    for (const person of Object.keys(who)) await Promise.all(Object.keys(pages).map(async (key) => {
      const { id, file } = pages[key]!;
      const want = level(person, key);
      const label = `${person} and ${key}`;
      const r = await who[person]!.get(`/pages/${id}`);
      assert.equal(r.status, want ? 200 : 404, label);
      if (want) assert.deepEqual([r.data.canEdit, r.data.canManage], [want >= 2, want === 3], label);
      for (const path of ['branch', 'branch?below=1', 'history', 'comments', 'suggestions', 'limits']) assert.equal((await who[person]!.get(`/pages/${id}/${path}`)).status, want ? 200 : 404, `${label}: ${path}`);
      assert.equal((await who[person]!.get(`/pages/${id}/shares`)).status, want >= 2 ? 200 : want ? 403 : 404, `${label}: shares`);
      assert.equal((await who[person]!.raw(file)).status, want ? 200 : 404, `${label}: file`);
      assert.equal((await who[person]!.post(`/pages/${id}/comments`, { body: 'hello' })).status, want ? 200 : 404, `${label}: comment`);
      const editing = [
        () => who[person]!.patch(`/pages/${id}`, { icon: '📄' }), () => who[person]!.post(`/pages/${id}/check`), () => who[person]!.raw(`/api/pages/${id}/files?name=x.txt`, { method: 'POST', body: 'x' }),
        () => who[person]!.post('/pages', { space: pages[key]!.space, parent: id, title: 'Inside' }).then(async (x) => { if (x.status === 200) { await w.owner.del(`/pages/${x.data.id}`); await w.owner.del(`/pages/${x.data.id}/forever`); } return x; }),
      ];
      for (const [i, run] of editing.entries()) assert.equal((await run()).status, want >= 2 ? 200 : want ? 403 : 404, `${label}: edit ${i}`);
      const tab = new Typist(w.base, id, who[person]!.cookie);
      if (!want) await assert.rejects(tab.ready, /404/, `${label}: typing`);
      else {
        await tab.ready;
        tab.text.insert(0, `${person} `);
        await pause(want >= 2 ? 450 : 60);
        assert.equal(w.app.live.text(id).startsWith(`${person} `), want >= 2, `${label}: typing`);
        tab.stop();
        await tab.closed;
      }
      checked++;
    }));
    assert.equal(checked, 5 * 14);
  });

  it('never gives away a word of a page someone cannot open, however they ask', async () => {
    const mcp = async (key: string, name: string, args: object) => {
      const r = await w.nobody.raw('/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return r.text();
    };
    const tmp = mkdtempSync(join(tmpdir(), 'wk-leak-'));
    const all = Object.keys(pages);
    for (const person of Object.keys(who)) {
      const me = who[person]!;
      const key = await w.key(me, 'read');
      const spaces = Object.keys(spaceLevel);
      const heard: [string, string][] = [];
      const ask = async (path: string) => { const r = await me.raw(`/api${path}`); heard.push([path, await r.text()]); };
      for (const p of ['/me', '/home', '/care', '/notices', '/templates', '/people', '/activity', '/groups', '/keys', '/admin', '/hooks', '/search?q=Title', '/search?q=Text', '/search?q=zq', '/search?q=z', '/search?tag=x', '/search?q=txt', '/search?q=%2B%2B%2B']) await ask(p);
      for (const s of spaces) {
        for (const p of ['tree', 'map', 'trash', 'members', 'groups']) await ask(`/spaces/${s}/${p}`);
        const zip = await me.raw(`/api/spaces/${s}/export`);
        if (zip.status === 200) {
          writeFileSync(join(tmp, 'x.zip'), Buffer.from(await zip.arrayBuffer()));
          const z = new ZipReader(join(tmp, 'x.zip'));
          heard.push([`export ${s}`, z.entries.map((e) => `${e.name}\n${z.data(e)}`).join('\n')]);
          z.close();
        }
      }
      for (const p of Object.keys(ids)) if (p !== 'group') await ask(`/people/${ids[p]}`);
      for (const k of all) {
        const { word, id } = pages[k]!;
        // The words that were searched for come back in no answer, so finding one means a page was found.
        for (const q of [word, word.slice(0, -2), word.slice(2, 5), word.replace('q', 'x'), `${word}.txt`]) await ask(`/search?q=${encodeURIComponent(q)}`);
        await ask(`/search?tag=tag-${word}`);
        for (const p of ['', '/branch?below=1', '/history', '/comments', '/suggestions', '/limits', '/shares']) await ask(`/pages/${id}${p}`);
        for (const [tool, args] of [['search_pages', { query: word }], ['read_page', { page_id: id }], ['search_pages', { tag: `tag-${word}` }]] as const) heard.push([`ai ${tool} ${k}`, await mcp(key, tool, args)]);
      }
      for (const s of spaces) heard.push([`ai list ${s}`, await mcp(key, 'list_pages', { space_id: s })]);
      for (const k of all) {
        const { word } = pages[k]!;
        const found = heard.filter(([, text]) => text.toLowerCase().includes(word.toLowerCase()));
        if (opens(person, k)) assert.ok(found.length > 5, `${person} should find ${k}`);
        else for (const [path, text] of found) {
          // Pages someone can open may hold links by title to ones they cannot. That much is the author's own text: [[Title]], known as a link that leads nowhere.
          const rest = text.replace(new RegExp(`\\[\\[Title ${word}`, 'g'), '').replace(new RegExp(`"title ${word}":null`, 'gi'), '').replace(/"missing":\[[^\]]*\]/g, '').toLowerCase();
          const at = rest.indexOf(word.toLowerCase());
          assert.ok(at < 0, `${person} saw ${k} through ${path}: ${rest.slice(Math.max(0, at - 150), at + 80)}`);
        }
      }
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  it('tells open browsers only about pages they may open', async () => {
    const ears = Object.fromEntries(await Promise.all(Object.keys(who).map(async (p) => [p, await listen(w, who[p]!)] as const)));
    await pause(100);
    for (const p of Object.values(pages)) {
      await w.owner.patch(`/pages/${p.id}`, { title: `Title ${p.word} again` });
      await w.owner.post(`/pages/${p.id}/comments`, { body: 'news' });
    }
    // The owner may open everything, so once she has heard it all, so has everyone else.
    const comment = (key: string) => `"type":"comments","space":"${pages[key]!.space}","page":"${pages[key]!.id}"`;
    await until(() => Object.keys(pages).every((k) => ears['olga']!.text.includes(pages[k]!.word) && ears['olga']!.text.includes(comment(k))), 'the owner to hear everything', 10_000);
    await pause(150);
    for (const person of Object.keys(who)) for (const key of Object.keys(pages)) {
      const { word } = pages[key]!;
      const text = ears[person]!.text;
      assert.equal(text.includes(word), opens(person, key), `${person} heard the title of ${key}`);
      assert.equal(text.includes(comment(key)), opens(person, key), `${person} heard about a comment on ${key}`);
      ears[person]!.stop();
    }
  });

  it('takes effect at once, in both directions', async () => {
    const id = await w.page(w.owner, { title: 'Moving target', body: 'text' });
    const inside = await w.page(w.owner, { title: 'Inside it', parent: id });
    const [mia, noor] = [who['mia']!, who['noor']!];
    const ear = await listen(w, noor);
    const tab = new Typist(w.base, inside, noor.cookie);
    await tab.ready;
    await pause(150);
    ear.text = '';
    assert.equal((await mia.put(`/pages/${id}/limits`, { closed: 2, people: [] })).status, 200);
    assert.equal(await tab.closed, 4403);
    assert.equal((await noor.get(`/pages/${inside}`)).status, 404);
    assert.equal((await mia.get(`/pages/${inside}`)).data.canEdit, true, 'whoever sets a limit can still edit');
    await until(() => ear.text.includes('"tree"'), 'the list to change for others');
    assert.ok(!(await noor.get(`/spaces/${w.team}/tree`)).data.some((p: any) => p.id === id || p.id === inside));
    assert.equal((await noor.put(`/pages/${id}/limits`, { closed: 0 })).status, 404);
    // Adding someone lets them in, and only as far as was said.
    await mia.put(`/pages/${id}/limits`, { closed: 2, people: [{ id: ids['noor'], role: 'view' }] });
    assert.equal((await noor.get(`/pages/${inside}`)).data.canEdit, false);
    assert.equal((await noor.put(`/pages/${id}/limits`, { closed: 0 })).status, 403);
    await mia.put(`/pages/${id}/limits`, { closed: 0 });
    assert.equal((await noor.get(`/pages/${inside}`)).data.canEdit, true);
    // Someone who may read hears about the last change, even when several come close together.
    ear.text = '';
    for (const closed of [2, 1, 2, 0]) await mia.put(`/pages/${id}/limits`, { closed, people: closed ? [{ id: ids['noor'], role: closed === 1 ? 'edit' : 'view' }] : [] });
    await until(() => ear.text.includes(`"type":"page","space":"${w.team}","page":"${id}"`), 'news about the page');
    ear.stop();
  });

  it('follows a page when it moves, and never opens it up by accident', async () => {
    const [mia, noor] = [who['mia']!, who['noor']!];
    const home = await w.page(w.owner, { title: 'Closed home' });
    await w.owner.put(`/pages/${home}/limits`, { closed: 2, people: [{ id: ids['mia'], role: 'edit' }] });
    const page = await w.page(w.owner, { title: 'Wanderer', body: 'x' });
    const under = await w.page(w.owner, { title: 'Under it', parent: page });
    const can = async (p: string) => (await noor.get(`/pages/${p}`)).status === 200;
    assert.deepEqual([await can(page), await can(under)], [true, true]);
    await mia.post(`/pages/${page}/move`, { parent: home });
    assert.deepEqual([await can(page), await can(under)], [false, false], 'inside a limited page');
    // Trashed on its own, and then the page around it is deleted for good. Putting it back must not show it to everyone.
    await mia.del(`/pages/${page}`);
    await w.owner.del(`/pages/${home}`);
    await w.owner.del(`/pages/${home}/forever`);
    assert.equal((await mia.post(`/pages/${page}/restore`)).status, 200);
    assert.deepEqual([await can(page), await can(under)], [false, false], 'after losing the page around it');
    assert.equal((await mia.get(`/pages/${under}`)).status, 200);
    await mia.put(`/pages/${page}/limits`, { closed: 0 });
    assert.deepEqual([await can(page), await can(under)], [true, true]);
    // Someone who cannot see the target cannot move a page there either.
    const closed = await w.page(w.owner, { title: 'Closed' });
    await w.owner.put(`/pages/${closed}/limits`, { closed: 2, people: [] });
    assert.equal((await noor.post(`/pages/${page}/move`, { parent: closed })).status, 404);
  });

  it('turns off public links when a page is limited, and leaves limited pages out of links above them', async () => {
    const top = await w.page(w.owner, { title: 'Shared top', body: 'top text' });
    const child = await w.page(w.owner, { title: 'Shared child', parent: top, body: 'child text' });
    const secret = await w.page(w.owner, { title: 'Hidden child', parent: top, body: 'hidden text' });
    const link = async (p: string, subpages = true) => (await w.owner.post(`/pages/${p}/shares`, { subpages })).data.link.split('/').pop();
    const [all, own] = [await link(top), await link(secret)];
    const r = await w.owner.put(`/pages/${secret}/limits`, { closed: 2, people: [] });
    assert.equal(r.data.links, 1);
    assert.equal((await w.nobody.get(`/shared/${own}`)).status, 404);
    const seen = (await w.nobody.get(`/shared/${all}`)).data;
    assert.deepEqual(seen.tree.map((x: any) => x.title).sort(), ['Shared child', 'Shared top']);
    assert.equal((await w.nobody.get(`/shared/${all}?page=${child}`)).status, 200);
    assert.equal((await w.nobody.get(`/shared/${all}?page=${secret}`)).status, 404);
    // A link made on purpose afterwards works, for that page alone.
    assert.equal((await w.nobody.get(`/shared/${await link(secret)}`)).data.page.body, 'hidden text');
  });

  it('asks for people who can open the space, and keeps keys out of it', async () => {
    const id = await w.page(w.owner);
    const key = w.as({ authorization: `Bearer ${await w.key(w.owner, 'write')}` });
    assert.equal((await key.put(`/pages/${id}/limits`, { closed: 2, people: [] })).status, 403);
    assert.equal((await w.owner.put(`/pages/${id}/limits`, { closed: 5 })).status, 400);
    const secret = Object.keys(spaceLevel)[2]!;
    const hidden = await w.page(w.owner, { space: secret });
    const r = await w.owner.put(`/pages/${hidden}/limits`, { closed: 2, people: [{ id: ids['mia'], role: 'view' }] });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /already be able to open the space/);
    assert.equal((await who['noor']!.get(`/pages/${hidden}`)).status, 200, 'a refused change changes nothing');
  });
});
