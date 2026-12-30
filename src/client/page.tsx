import { diffLines, diffWordsWithSpace } from 'diff';
import { Bell, BellOff, Bold, Check as Tick, Code, Copy as CopyIcon, Ellipsis, FileText, FolderInput, History, Italic, LayoutTemplate, Link2, Menu as MenuIcon, MessageSquare, MessageSquarePlus, Paperclip, Pencil, Presentation, Printer, Share2, Smile, Sparkles, Star, Strikethrough, Trash2, X } from 'lucide';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { EditorView } from '@codemirror/view';
import { type Page, type Person, actions, ago, api, attempt, bump, count, day, exact, go, language, loadTree, pagePath, set, size, stampDay, state, t, toast, use, useLoad } from './lib.ts';
import { PrintDialog } from './tools.tsx';
import type { LiveDoc, LiveStatus } from './livedoc.ts';
import { enhance, render } from './markdown.ts';
import { link, movePage, newPage, trashPage } from './shell.tsx';
import { Avatar, Check, Choice, Copy, Dialog, Emoji, Field, Form, Icon, IconButton, Menu, close, confirmThen, isDark, open, px, useDark } from './ui.tsx';

/** Finished page text: safe HTML, colored code, diagrams, and links that open without a full reload. */
export function Prose({ body, links, filesFrom, pageLink, onMissing, onTask }: { body: string; onTask?: (index: number, on: boolean) => Promise<unknown>; links?: Record<string, string | null>; filesFrom?: string; pageLink?: (id: string) => string; onMissing?: (title: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const dark = useDark();
  const extras = use((s) => s.version['plugins']);
  const html = useMemo(() => render(body, { links, filesFrom, pageLink }), [body, JSON.stringify(links), filesFrom]);
  useLayoutEffect(() => { ref.current!.innerHTML = html;
    if (onTask) for (const [n, box] of ref.current!.querySelectorAll<HTMLInputElement>('li.task input').entries()) { box.disabled = false; box.onchange = () => void onTask(n, box.checked).then((ok) => { if (ok === undefined) box.checked = !box.checked; }); }
    void enhance(ref.current!, dark);
  }, [html, dark, !onTask, extras]);
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (a.dataset.create !== undefined) { e.preventDefault(); onMissing?.(a.dataset.create); return; }
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#') && !href.startsWith('#pg-')) { e.preventDefault(); jump(href.slice(1)); history.replaceState(null, '', `${location.pathname}${location.search}${href}`); } else if (/^\/(p|s)\/[^?#]+/.test(href) && !href.includes('/files/')) { e.preventDefault(); go(href); }
  };
  return <div class="prose" ref={ref} onClick={click} />;
}
export function jump(hash: string) { let id = hash; try { id = decodeURIComponent(hash); } catch { /* use as is */ } document.getElementById(`s-${id}`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }

type Panel = '' | 'comments' | 'history' | 'suggestions';

export function PageView({ id }: { id: string }) {
  const version = use((s) => s.version[`page:${id}`] ?? 0);
  const { data: page, error } = useLoad(() => api<Page>(`/pages/${id}`), [id, version]);
  if (error?.status === 404) return <div class="sheet"><h1>We could not find that page</h1><p>It may have been deleted, or you may not have access to it.</p><a class="button" {...link('/')}>Go home</a></div>;
  if (!page || page.id !== id) return <div class="sheet" aria-busy="true">{error && <p class="error">{error.message}</p>}</div>;
  return <Loaded key={id} page={page} />;
}

function Loaded({ page }: { page: Page }) {
  const path = use((s) => s.path);
  const editing = /\?(.*&)?edit\b/.test(path) && page.canEdit && !page.trashedAt;
  const [panel, setPanel] = useState<Panel>('');
  const [quote, setQuote] = useState('');
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const presence = use((s) => s.version[`presence:${page.id}`] ?? 0);
  const [here, setHere] = useState<Person[]>(page.editing);
  useEffect(() => { if (presence) void api<Page>(`/pages/${page.id}`).then((p) => setHere(p.editing), () => {}); }, [presence]);
  useEffect(() => setHere(page.editing), [page]);
  useEffect(() => { document.title = `${page.title} · ${state.me?.team ?? 'Quillhouse'}`; }, [page.title]);
  useEffect(() => { if (location.hash && !editing) setTimeout(() => jump(location.hash.slice(1)), 150); }, []);

  const edit = (on: boolean) => { go(on ? `/p/${page.id}?edit` : pagePath(page), true); if (!on) bump(`page:${page.id}`); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'e' || e.metaKey || e.ctrlKey || e.altKey || editing || !page.canEdit || state.dialog) return;
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable=true]')) return;
      e.preventDefault();
      edit(true);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [editing, page.canEdit]);
  const change = (body: object) => attempt(() => api(`/pages/${page.id}`, { method: 'PATCH', body }));
  const others = here.filter((p) => p.id !== state.me!.user.id);
  const saying: Record<LiveStatus, string> = { connecting: 'Connecting…', saving: 'Saving…', saved: 'Saved', offline: 'Offline. Keep this tab open.' };

  return (
    <>
      <header class="bar">
        <button type="button" class="icon-button only-small" aria-label="Open menu" onClick={() => set({ menu: true })}><Icon i={MenuIcon} /></button>
        <nav class="crumbs" aria-label="Where this page is"><a {...link(`/space/${page.space.id}`)}>{page.space.name}</a>{page.above.map((a) => <span key={a.id}><i>/</i><a {...link(pagePath(a))}>{a.title}</a></span>)}</nav>
        <div class="bar-end">
          {others.length > 0 && <span class="avatars" aria-label={`Editing now: ${others.map((o) => o.name).join(', ')}`}>{others.slice(0, 4).map((o) => <Avatar key={o.id} who={o} />)}{others.length > 4 && <small>+{others.length - 4}</small>}</span>}
          {editing && <span class={`status ${status}`} role="status">{saying[status]}</span>}
          {!page.trashedAt && <>
            <IconButton i={Star} label={page.starred ? 'Remove star' : 'Star'} on={page.starred} onClick={async () => { await attempt(() => api(`/pages/${page.id}/star`, { method: 'PUT', body: { on: !page.starred } })); bump(`page:${page.id}`); }} />
            <IconButton i={MessageSquare} label="Comments" badge={page.openComments} on={panel === 'comments'} onClick={() => setPanel(panel === 'comments' ? '' : 'comments')} />
            <IconButton i={History} label="History" on={panel === 'history'} onClick={() => setPanel(panel === 'history' ? '' : 'history')} />
            {page.canEdit && <IconButton i={Share2} label="Share" onClick={() => open(<Share page={page} />)} />}
            <Menu label="More" icon={Ellipsis} items={[
              { text: 'Copy link', icon: Link2, run: () => { void navigator.clipboard?.writeText(`${state.me!.base}/p/${page.id}`).then(() => toast('Link copied')); } },
              { text: page.following ? 'Stop following' : 'Follow changes', icon: page.following ? BellOff : Bell, run: async () => { await attempt(() => api(`/pages/${page.id}/follow`, { method: 'PUT', body: { on: !page.following } }), page.following ? 'You no longer follow this page' : 'You will get a notice when this page changes'); bump(`page:${page.id}`); } },
              { text: 'Print or save as PDF', icon: Printer, run: () => open(<PrintDialog page={page} />) },
              { text: 'Show as slides', icon: Presentation, run: () => go(`/present/${page.id}`) },
              page.files.length > 0 && { text: 'Files on this page', icon: Paperclip, run: () => open(<Files page={page} />) },
              ...actions.map((a) => ({ text: a.label, run: () => a.run({ id: page.id, title: page.title, body: page.body }) })),
              { text: 'Copy as Markdown', icon: CopyIcon, run: () => { void navigator.clipboard?.writeText(`# ${page.title}\n\n${page.body}`).then(() => toast('Copied')); } },
              page.canEdit && { text: 'Make a copy', icon: FileText, run: () => void newPage(page.space.id, page.parent, { title: `${page.title} (copy)`, from: page.id }) },
              page.canEdit && { text: page.template ? 'Stop using as a template' : 'Use as a template', icon: LayoutTemplate, run: async () => { await change({ template: !page.template }); toast(page.template ? 'No longer a template' : 'Saved as a template'); } },
              page.canEdit && { text: 'Move', icon: FolderInput, run: () => movePage(page, page.space.id) },
              page.canEdit && { text: 'Move to trash', icon: Trash2, bad: true, run: () => trashPage(page) },
            ]} />
            {page.canEdit && (editing ? <button type="button" class="primary" onClick={() => edit(false)}><Icon i={Tick} size={16} />Done</button> : <button type="button" class="primary" title="Edit (E)" onClick={() => edit(true)}><Icon i={Pencil} size={15} />Edit</button>)}
          </>}
        </div>
      </header>
      <div class={`page-grid ${panel ? 'has-panel' : ''}`}>
        <article class="paper">
          {page.trashedAt && <div class="banner">This page is in the trash. <button type="button" onClick={async () => { await attempt(() => api(`/pages/${page.id}/restore`, { method: 'POST' }), 'Put back'); bump(`page:${page.id}`); void loadTree(page.space.id); }}>Put it back</button></div>}
          {page.openSuggestions > 0 && !editing && <button type="button" class="banner suggest" onClick={() => setPanel(panel === 'suggestions' ? '' : 'suggestions')}><Icon i={Sparkles} size={17} />{count(page.openSuggestions, '{0} suggested edit waiting for review', '{0} suggested edits waiting for review')}</button>}
          <Title page={page} editing={editing} change={change} />
          <p class="byline">{page.updatedBy && <><a class="who-link" {...link(`/person/${page.updatedBy.id}`)}><Avatar who={page.updatedBy} size={20} />{page.updatedBy.name}</a><span title={exact(page.updatedAt)}>{t('changed this {0}', ago(page.updatedAt))}</span>{page.updatedVia === 'ai' && <span class="ai-tag"><Icon i={Sparkles} size={12} />using AI</span>}</>}{page.seenBy > 1 && <span class="seen" title={t('Opened at least once by this many people')}>{count(page.seenBy, 'Seen by {0} person', 'Seen by {0} people')}</span>}{page.template && <span class="tag">Template</span>}</p>
          <Tags page={page} change={change} />
          {editing ? <Editor page={page} onStatus={setStatus} onRefused={(why) => { toast(why, { bad: true }); edit(false); }} onDone={() => edit(false)} />
            : page.body.trim() ? <Selectable onQuote={(q) => { setQuote(q); setPanel('comments'); }}><Prose body={page.body} links={page.links} onTask={page.canEdit && !page.trashedAt ? (index, on) => attempt(() => api(`/pages/${page.id}/task`, { body: { index, on } })) : undefined} onMissing={(title) => page.canEdit ? void newPage(page.space.id, page.parent, { title }) : toast('This page does not exist yet.')} /></Selectable>
              : <p class="empty">{page.canEdit ? <>This page is empty. <button type="button" class="link" onClick={() => edit(true)}>Start writing</button></> : 'This page is empty.'}</p>}
        </article>
        {panel ? <aside class="panel">
          <div class="panel-head"><h2>{panel === 'comments' ? 'Comments' : panel === 'history' ? 'History' : 'Suggested edits'}</h2><IconButton i={X} label="Close" onClick={() => setPanel('')} /></div>
          {panel === 'comments' && <Comments page={page} quote={quote} clearQuote={() => setQuote('')} />}
          {panel === 'history' && <Versions page={page} />}
          {panel === 'suggestions' && <Suggestions page={page} />}
        </aside> : <Rail page={page} editing={editing} change={change} />}
      </div>
    </>
  );
}

function Title({ page, editing, change }: { page: Page; editing: boolean; change: (b: object) => Promise<unknown> }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const last = useRef(page.title);
  const fit = () => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } };
  useEffect(() => { fit(); if (editing && page.title === 'Untitled') { ref.current?.focus(); ref.current?.select(); } }, [editing]);
  useEffect(() => { if (ref.current && document.activeElement !== ref.current) { ref.current.value = page.title; fit(); } last.current = page.title; }, [page.title]);
  const save = () => { const v = ref.current!.value.replace(/\s+/g, ' ').trim(); if (v && v !== last.current) { last.current = v; void change({ title: v }); } };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  if (!editing) return <h1 class="title">{page.icon && <Emoji icon={page.icon} />}{page.title}</h1>;
  return (
    <div class="title editing">
      <input class="icon-in" defaultValue={page.icon} maxLength={8} placeholder="🙂" aria-label="Icon" title="Paste or type an emoji" onChange={(e) => void change({ icon: e.currentTarget.value.trim() })} />
      <textarea ref={ref} rows={1} defaultValue={page.title} maxLength={200} aria-label="Page title" onInput={() => { fit(); clearTimeout(timer.current); timer.current = setTimeout(save, 600); }} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); document.querySelector<HTMLElement>('.cm-content')?.focus(); } }} />
    </div>
  );
}

function Tags({ page, change }: { page: Page; change: (b: object) => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  if (!page.tags.length && !page.canEdit) return null;
  const add = async (v: string) => { const t = v.trim().replace(/^#+/, ''); setAdding(false); if (t && !page.tags.some((x) => x.toLowerCase() === t.toLowerCase())) { await change({ tags: [...page.tags, t] }); bump(`page:${page.id}`); } };
  return (
    <div class="tags">
      {page.tags.map((t) => <span class="tag" key={t}>#{t}{page.canEdit && <button type="button" aria-label={`Remove tag ${t}`} onClick={async () => { await change({ tags: page.tags.filter((x) => x !== t) }); bump(`page:${page.id}`); }}><Icon i={X} size={11} /></button>}</span>)}
      {page.canEdit && (adding ? <input class="tag-in" ref={(el) => { el?.focus(); }} maxLength={40} aria-label="New tag" onBlur={(e) => void add(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = ''; setAdding(false); } }} /> : <button type="button" class="tag-add" onClick={() => setAdding(true)}>Add tag</button>)}
    </div>
  );
}

// ---------- editing ----------
function Editor({ page, onStatus, onRefused, onDone }: { page: Page; onStatus: (s: LiveStatus) => void; onRefused: (why: string) => void; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const view = useRef<EditorView | null>(null);
  const live = useRef<LiveDoc | null>(null);
  const kit = useRef<typeof import('./editor.ts') | null>(null);
  const [bubble, setBubble] = useState<{ x: number; y: number } | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let gone = false;
    const leave = (e: BeforeUnloadEvent) => { if (live.current?.unsaved) e.preventDefault(); };
    addEventListener('beforeunload', leave);
    void Promise.all([import('./editor.ts'), import('./livedoc.ts')]).then(([ed, ld]) => {
      if (gone) return;
      kit.current = ed;
      const doc: LiveDoc = new ld.LiveDoc(page.id, () => {
        onStatus(doc.status);
        if (doc.ready && !view.current && !gone) {
          const me = state.me!.user;
          doc.presence.setLocalStateField('user', { name: me.name, color: me.color, colorLight: `${me.color}33` });
          view.current = ed.createEditor(box.current!, doc, page.id, {
            pickFile: () => file.current?.click(), done: onDone, draw: (src, replace) => void sketch(src, replace),
            select: (v) => {
              const r = v.state.selection.main;
              if (r.empty || !v.hasFocus) { setBubble(null); return; }
              v.requestMeasure({ key: 'bubble', read: () => { const a = v.coordsAtPos(r.from); const b = v.coordsAtPos(r.to); const o = box.current!.getBoundingClientRect(); return a && b ? { x: Math.max(0, Math.min((a.left + (a.top === b.top ? b.left : o.right)) / 2 - o.left - 95, o.width - 200)), y: a.top - o.top - 46 } : null; }, write: (p) => setBubble(p) });
            },
          });
          setReady(true);
          if (document.activeElement?.tagName !== 'TEXTAREA') view.current.focus();
        }
      }, onRefused);
      live.current = doc;
    });
    return () => { gone = true; removeEventListener('beforeunload', leave); view.current?.destroy(); live.current?.stop(); };
  }, [page.id]);
  const sketch = async (src: string | null, replace: (url: string) => void) => {
    const { drawing } = await import('./draw.ts');
    const f = await drawing(src, { dark: isDark(), language, words: { done: t('Done'), cancel: t('Cancel'), leave: t('Leave without saving') } });
    if (f) { const up = await attempt(() => api<{ url: string }>(`/pages/${page.id}/files?name=drawing.svg`, { raw: f })); if (up) replace(up.url); }
    view.current?.focus();
  };
  const tool = (i: unknown, label: string, run: (v: EditorView, k: typeof import('./editor.ts')) => void) => <button type="button" aria-label={label} title={label} onMouseDown={(e) => { e.preventDefault(); if (view.current && kit.current) run(view.current, kit.current); }}><Icon i={i} size={16} /></button>;
  return (
    <div class="editor">
      {!ready && <p class="empty">Opening the editor…</p>}
      <div ref={box} />
      {bubble && <div class="bubble" style={{ left: px(bubble.x), top: px(bubble.y) }} role="toolbar" aria-label="Text style">
        {tool(Bold, 'Bold', (v, k) => k.wrap(v, '**'))}{tool(Italic, 'Italic', (v, k) => k.wrap(v, '*'))}{tool(Strikethrough, 'Strikethrough', (v, k) => k.wrap(v, '~~'))}{tool(Code, 'Code', (v, k) => k.wrap(v, '`'))}{tool(Link2, 'Link', (v, k) => k.addLink(v))}
      </div>}
      <input type="file" multiple hidden ref={file} onChange={(e) => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; if (f.length && view.current && kit.current) void kit.current.uploadInto(view.current, page.id, f); }} />
      {ready && <div class="editor-foot"><button type="button" class="plain" onClick={() => file.current?.click()}><Icon i={Paperclip} size={15} />Add a picture or file</button><span>Type <kbd>/</kbd> for more, <kbd>[[</kbd> to link a page</span></div>}
    </div>
  );
}

function Selectable({ children, onQuote }: { children: any; onQuote: (q: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    const f = () => {
      const s = getSelection();
      const text = s?.toString().replace(/\s+/g, ' ').trim() ?? '';
      if (!s || s.isCollapsed || text.length < 2 || !box.current?.contains(s.anchorNode) || !box.current.contains(s.focusNode)) { setAt(null); return; }
      const r = s.getRangeAt(0).getBoundingClientRect();
      const o = box.current.getBoundingClientRect();
      setAt({ x: Math.max(0, Math.min(r.left + r.width / 2 - o.left - 55, o.width - 120)), y: r.top - o.top - 42, text: text.slice(0, 500) });
    };
    document.addEventListener('selectionchange', f);
    return () => document.removeEventListener('selectionchange', f);
  }, []);
  return <div class="selectable" ref={box}>{children}{at && <button type="button" class="bubble one" style={{ left: px(at.x), top: px(at.y) }} onMouseDown={(e) => { e.preventDefault(); onQuote(at.text); getSelection()?.removeAllRanges(); }}><Icon i={MessageSquarePlus} size={15} />Comment</button>}</div>;
}

// ---------- the slip: who has checked this page, and when ----------
const EVERY: [string, string][] = [['', 'No schedule'], ['7', 'Every week'], ['30', 'Every month'], ['90', 'Every 3 months'], ['180', 'Every 6 months'], ['365', 'Every year']];
function Rail({ page, editing, change }: { page: Page; editing: boolean; change: (b: object) => Promise<unknown> }) {
  const heads = useMemo(() => {
    const el = document.createElement('div');
    el.innerHTML = render(page.body);
    return [...el.querySelectorAll('h1, h2, h3')].map((h) => { h.querySelector('.anchor')?.remove(); return { id: h.id.slice(2), text: h.textContent ?? '', level: Number(h.tagName[1]) }; });
  }, [page.body]);
  const top = Math.min(...heads.map((h) => h.level));
  const say = page.fresh.state === 'due' ? 'Needs a check' : page.fresh.state === 'soon' ? 'Check due soon' : page.fresh.state === 'ok' ? 'Checked and correct' : page.checkedAt ? 'Checked' : 'Not checked yet';
  return (
    <aside class="rail">
      <section class={`slip ${page.fresh.state}`} aria-label="Page checks">
        <h2>{say}</h2>
        <ol>{page.stamps.slice(0, 4).map((s, n) => <li key={s.at}><span class="stamp" style={{ rotate: `${[-2.2, 1.4, -0.8, 2][n % 4]}deg` }}>{stampDay(s.at)}</span><span>{s.who?.name}</span></li>)}{Array.from({ length: Math.max(1, 3 - page.stamps.length) }, (_, n) => <li key={`e${n}`} class="blank" />)}</ol>
        {page.fresh.dueAt && <p>{page.fresh.state === 'due' ? 'Was due' : 'Next check'} {ago(page.fresh.dueAt)}</p>}
        <p class="keeper">{page.owner ? <><Avatar who={page.owner} size={20} />{page.owner.name} looks after this</> : 'No one looks after this page'}</p>
        {page.canEdit && !page.trashedAt && <div class="slip-tools">
          <button type="button" class="stamp-button" onClick={() => attempt(() => api(`/pages/${page.id}/check`, { method: 'POST' }), 'Stamped as correct today')}>Still correct</button>
          <button type="button" class="link" onClick={() => open(<Schedule page={page} change={change} />)}>Set up checks</button>
        </div>}
      </section>
      {!editing && heads.length > 1 && <nav class="outline" aria-label="On this page"><h2>On this page</h2>{heads.map((h) => <a key={h.id} href={`#${h.id}`} style={{ paddingLeft: px((h.level - top) * 12) }} onClick={(e) => { e.preventDefault(); jump(h.id); }}>{h.text}</a>)}</nav>}
      {page.linkedFrom.length > 0 && <section class="linked"><h2>Pages that link here</h2>{page.linkedFrom.map((l) => <a key={l.id} {...link(pagePath(l))}><Emoji icon={l.icon} fallback={<Icon i={FileText} size={14} />} />{l.title}</a>)}</section>}
    </aside>
  );
}
function Schedule({ page, change }: { page: Page; change: (b: object) => Promise<unknown> }) {
  const { data: people } = useLoad(() => api<Person[]>('/people'), []);
  return (
    <Dialog title="Keep this page correct">
      {people && <Form action="Save" cancel run={async (d) => { await change({ owner: d.owner || null, reviewDays: d.every ? Number(d.every) : null }); close(); toast('Saved'); }}>
        <Choice label="Who looks after it" name="owner" value={page.owner?.id ?? ''} options={[['', 'No one'], ...people.map((p) => [p.id, p.name] as [string, string])]} hint="They get a reminder when it is time to check." />
        <Choice label="How often to check it" name="every" value={String(page.reviewDays ?? '')} options={EVERY.some(([v]) => v === String(page.reviewDays ?? '')) ? EVERY : [...EVERY, [String(page.reviewDays), `Every ${page.reviewDays} days`]]} />
      </Form>}
    </Dialog>
  );
}

function Files({ page }: { page: Page }) {
  return <Dialog title="Files on this page"><div class="rows">{page.files.map((f) => <a class="row" key={f.id} href={`/files/${f.id}/${encodeURIComponent(f.name)}`} target="_blank" rel="noopener"><Icon i={Paperclip} /><span class="grow"><strong>{f.name}</strong><small>{size(f.size)}, {day(f.at)}</small></span></a>)}</div></Dialog>;
}

// ---------- comments ----------
interface Comment { id: string; thread: string | null; body: string; quote: string; resolved: boolean; at: number; edited: number | null; who: Person | null; reactions: { emoji: string; count: number; mine: boolean; names: string }[] }
function Comments({ page, quote, clearQuote }: { page: Page; quote: string; clearQuote: () => void }) {
  const v = use((s) => s.version[`comments:${page.id}`] ?? 0);
  const { data } = useLoad(() => api<Comment[]>(`/pages/${page.id}/comments`), [page.id, v]);
  const [done, setDone] = useState(false);
  if (!data) return null;
  const threads = data.filter((c) => !c.thread && (done || !c.resolved));
  const closed = data.filter((c) => !c.thread && c.resolved).length;
  return (
    <div class="comments">
      <Say key={quote} page={page} quote={quote} onSent={clearQuote} onDrop={clearQuote} />
      {!threads.length && <p class="empty">No open comments. Select some words on the page to comment on them.</p>}
      {threads.map((t) => (
        <section class={`thread ${t.resolved ? 'resolved' : ''}`} key={t.id}>
          {t.quote && <blockquote onClick={() => findText(t.quote)} title="Show on the page">{t.quote}</blockquote>}
          {[t, ...data.filter((c) => c.thread === t.id)].map((c) => <One key={c.id} c={c} page={page} />)}
          <div class="thread-foot">{!t.resolved && <Reply page={page} thread={t.id} />}<button type="button" class="link" onClick={() => attempt(() => api(`/comments/${t.id}`, { method: 'PATCH', body: { resolved: !t.resolved } }))}>{t.resolved ? 'Open again' : 'Resolve'}</button></div>
        </section>
      ))}
      {closed > 0 && <button type="button" class="link" onClick={() => setDone(!done)}>{done ? 'Hide resolved' : `Show ${closed} resolved`}</button>}
    </div>
  );
}
function One({ c, page }: { c: Comment; page: Page }) {
  const mine = c.who?.id === state.me!.user.id;
  const [edit, setEdit] = useState(false);
  return (
    <div class="comment">
      <Avatar who={c.who} />
      <div class="grow"><p class="who"><strong>{c.who?.name ?? 'Someone'}</strong><time title={exact(c.at)}>{ago(c.at)}{c.edited ? ', edited' : ''}</time>
        {(mine || page.canManage) && <Menu label="Comment actions" icon={Ellipsis} items={[mine && { text: 'Edit', icon: Pencil, run: () => setEdit(true) }, { text: 'Delete', icon: Trash2, bad: true, run: () => confirmThen('Delete this comment?', c.thread ? 'It cannot be undone.' : 'Its replies are deleted too. It cannot be undone.', 'Delete comment', () => api(`/comments/${c.id}`, { method: 'DELETE' })) }]} />}</p>
        {edit ? <Form action="Save" run={async (d) => { await api(`/comments/${c.id}`, { method: 'PATCH', body: { body: d.body } }); setEdit(false); }}><textarea name="body" rows={3} required defaultValue={c.body} aria-label="Edit comment" /></Form> : <Prose body={c.body} />}
        <Reactions c={c} />
      </div>
    </div>
  );
}
const FACES = ['👍', '❤️', '🎉', '😄', '👀', '🙏'];
function Reactions({ c }: { c: Comment }) {
  const [pick, setPick] = useState(false);
  const set = (emoji: string, on: boolean) => { setPick(false); void attempt(() => api(`/comments/${c.id}/react`, { method: 'PUT', body: { emoji, on } })); };
  return (
    <div class="reactions">
      {c.reactions.map((r) => <button type="button" key={r.emoji} class={r.mine ? 'mine' : ''} aria-pressed={r.mine} title={r.names} onClick={() => set(r.emoji, !r.mine)}>{r.emoji} {r.count}</button>)}
      {pick ? FACES.map((f) => <button type="button" key={`p${f}`} aria-label={f} onClick={() => set(f, true)}>{f}</button>) : <button type="button" class="add" aria-label="Add a reaction" title="Add a reaction" onClick={() => setPick(true)}><Icon i={Smile} size={14} /></button>}
    </div>
  );
}
function Say({ page, quote, thread, onSent, onDrop }: { page: Page; quote?: string; thread?: string; onSent?: () => void; onDrop?: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => { if (quote || thread) ref.current?.focus(); void api<Person[]>('/people').then(setPeople, () => {}); }, []);
  const send = async () => {
    const body = ref.current!.value.trim();
    if (!body) return;
    const ok = await attempt(() => api(`/pages/${page.id}/comments`, { body: { body, quote, thread } }));
    if (ok) { ref.current!.value = ''; onSent?.(); }
  };
  const look = () => { const el = ref.current!; const m = /(?:^|\s)@([^@\n]{0,30})$/.exec(el.value.slice(0, el.selectionStart)); setAsked(m ? m[1]!.toLowerCase() : null); };
  const match = asked === null ? [] : people.filter((p) => p.name.toLowerCase().includes(asked) && p.name.toLowerCase() !== asked).slice(0, 5);
  return (
    <div class="say">
      {quote && <blockquote>{quote}<IconButton i={X} label="Remove quote" onClick={onDrop} /></blockquote>}
      <textarea ref={ref} rows={thread ? 2 : 3} placeholder={thread ? 'Reply' : 'Write a comment. Use @ to mention someone.'} aria-label={thread ? 'Reply' : 'Comment'} onInput={look} onBlur={() => setTimeout(() => setAsked(null), 150)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
      {match.length > 0 && <div class="mentions">{match.map((p) => <button type="button" key={p.id} onMouseDown={(e) => { e.preventDefault(); const el = ref.current!; const at = el.selectionStart; const before = el.value.slice(0, at).replace(/@[^@\n]*$/, `@${p.name} `); el.value = before + el.value.slice(at); el.setSelectionRange(before.length, before.length); setAsked(null); }}><Avatar who={p} size={20} />{p.name}</button>)}</div>}
      <button type="button" class="primary small" onClick={() => void send()}>{thread ? 'Reply' : 'Comment'}</button>
    </div>
  );
}
function Reply({ page, thread }: { page: Page; thread: string }) {
  const [on, setOn] = useState(false);
  return on ? <Say page={page} thread={thread} onSent={() => setOn(false)} /> : <button type="button" class="link" onClick={() => setOn(true)}>Reply</button>;
}
function findText(quote: string) {
  const root = document.querySelector('.paper .prose');
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const start = quote.slice(0, 40).toLowerCase();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.textContent ?? '').replace(/\s+/g, ' ').toLowerCase().includes(start.slice(0, Math.max(8, Math.min(start.length, (n.textContent ?? '').trim().length))))) { const el = n.parentElement!; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1800); return; }
  }
  toast('Those words are no longer on the page.');
}

// ---------- history and suggestions ----------
export function Diff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => {
    const parts = diffLines(before, after);
    const out: { kind: 'same' | 'add' | 'cut' | 'skip'; view: any }[] = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      const next = parts[i + 1];
      if (p.removed && next?.added && p.value.length + next.value.length < 20_000) {
        const words = diffWordsWithSpace(p.value.replace(/\n$/, ''), next.value.replace(/\n$/, ''));
        out.push({ kind: 'cut', view: words.filter((w) => !w.added).map((w, n) => w.removed ? <del key={n}>{w.value}</del> : w.value) });
        out.push({ kind: 'add', view: words.filter((w) => !w.removed).map((w, n) => w.added ? <ins key={n}>{w.value}</ins> : w.value) });
        i++;
      } else if (p.added || p.removed) out.push({ kind: p.added ? 'add' : 'cut', view: p.value.replace(/\n$/, '') });
      else {
        const lines = p.value.replace(/\n$/, '').split('\n');
        const first = i === 0;
        const last = i === parts.length - 1;
        if (lines.length > 7) { if (!first) out.push({ kind: 'same', view: lines.slice(0, 2).join('\n') }); out.push({ kind: 'skip', view: `${lines.length - (first || last ? 2 : 4)} lines not changed` }); if (!last) out.push({ kind: 'same', view: lines.slice(-2).join('\n') }); } else out.push({ kind: 'same', view: p.value.replace(/\n$/, '') });
      }
    }
    return out;
  }, [before, after]);
  if (before === after) return <p class="empty">The text did not change.</p>;
  return <div class="diff">{rows.map((r, n) => <div key={n} class={r.kind}>{r.view}</div>)}</div>;
}
function Versions({ page }: { page: Page }) {
  const { data } = useLoad(() => api<any[]>(`/pages/${page.id}/history`), [page.id, page.updatedAt]);
  const show = (v: any, newest: boolean) => {
    const View = () => {
      const { data: d, error } = useLoad(() => api<any>(`/pages/${page.id}/history/${v.id}`), []);
      return (
        <Dialog title={`${v.who?.name ?? 'Someone'}, ${exact(v.at)}`} wide>
          {error && <p class="error">{error.message}</p>}
          {v.note && <p>{v.note}</p>}
          {d && <Diff before={d.before} after={d.body} />}
          <div class="actions"><button type="button" class="plain" onClick={close}>Close</button>{page.canEdit && !newest && d && <button type="button" class="primary" onClick={async () => { if (await attempt(() => api(`/pages/${page.id}/history/${v.id}`, { method: 'POST' }), 'The page is back to that version')) { close(); bump(`page:${page.id}`); } }}>Go back to this version</button>}</div>
        </Dialog>
      );
    };
    open(<View />);
  };
  return <div class="rows">{data?.map((v, n) => <button type="button" class="row" key={v.id} onClick={() => show(v, n === 0)}><Avatar who={v.who} size={28} /><span class="grow"><strong>{v.who?.name ?? 'Someone'}{(v.via === 'ai' || /^Accepted a suggestion from AI/.test(v.note)) && <span class="ai-tag"><Icon i={Sparkles} size={12} />AI</span>}</strong><small>{v.note || (n === data.length - 1 ? 'Created the page' : v.via === 'import' ? 'Imported' : v.via === 'api' ? 'Changed it with a script' : 'Edited')}</small></span><time title={exact(v.at)}>{ago(v.at)}</time></button>)}</div>;
}
export interface Suggestion { id: string; kind: 'edit' | 'new'; page: string | null; title: string; note: string; via: string; at: number; base: string; body: string; space: string; who: Person | null }
export function SuggestionCard({ g, canEdit, onDone }: { g: Suggestion; canEdit: boolean; onDone: () => void }) {
  const decide = async (yes: boolean) => {
    const r = await attempt(() => api<{ page: string | null }>(`/suggestions/${g.id}/${yes ? 'accept' : 'decline'}`, { method: 'POST' }), yes ? 'Accepted' : 'Declined');
    if (r) { onDone(); if (g.page) bump(`page:${g.page}`); else if (yes && r.page) go(`/p/${r.page}`); }
  };
  return (
    <section class="suggestion">
      <p class="who"><Avatar who={g.who} /><strong>{g.who?.name}</strong>{g.via === 'ai' && <span class="ai-tag"><Icon i={Sparkles} size={12} />using AI</span>}<time title={exact(g.at)}>{ago(g.at)}</time></p>
      <h3>{g.kind === 'new' ? `New page: ${g.title}` : g.title}</h3>
      {g.note && <p>{g.note}</p>}
      <Diff before={g.base} after={g.body} />
      {canEdit && <div class="actions"><button type="button" class="plain" onClick={() => void decide(false)}>Decline</button><button type="button" class="primary" onClick={() => void decide(true)}>Accept</button></div>}
    </section>
  );
}
function Suggestions({ page }: { page: Page }) {
  const { data, reload } = useLoad(() => api<Suggestion[]>(`/pages/${page.id}/suggestions`), [page.id, page.openSuggestions]);
  return <div class="suggestions">{data?.length === 0 && <p class="empty">All reviewed.</p>}{data?.map((g) => <SuggestionCard key={g.id} g={g} canEdit={page.canEdit} onDone={reload} />)}</div>;
}

// ---------- sharing ----------
function Share({ page }: { page: Page }) {
  const { data, reload } = useLoad(() => api<any[]>(`/pages/${page.id}/shares`), []);
  const [made, setMade] = useState('');
  return (
    <Dialog title="Share this page">
      <p>Your team can already open it at this link.</p>
      <Copy text={`${state.me!.base}/p/${page.id}`} label="Copy link" />
      <h3>Share with anyone</h3>
      {made ? <><p>Anyone with this link can read the page.</p><Copy text={made} label="Copy link" /></> : (
        <Form action="Create public link" run={async (d) => { const r = await api<{ link: string }>(`/pages/${page.id}/shares`, { body: { subpages: !!d.subpages, password: d.password || undefined, days: d.days || undefined } }); setMade(r.link); reload(); }}>
          <div class="pair"><Choice label="Works for" name="days" options={[['7', '7 days'], ['30', '30 days'], ['', 'Until I turn it off']]} value="30" /><Field label="Password (if you want one)" name="password" type="text" autocomplete="off" minLength={4} /></div>
          <Check label="Include the pages inside this one" name="subpages" />
        </Form>)}
      {data && data.length > 0 && <><h3>Links that work now</h3><div class="rows">{data.map((s) => <div class="row" key={s.id}><span class="grow"><small>Made by {s.by} {ago(s.at)}{s.expires ? `, ends ${ago(s.expires)}` : ''}{s.password ? ', needs a password' : ''}{s.subpages ? ', with pages inside' : ''}</small></span><button type="button" onClick={() => void navigator.clipboard?.writeText(s.link).then(() => toast('Link copied'))}>Copy</button><button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/shares/${s.id}`, { method: 'DELETE' }), 'Link turned off'); setMade(''); reload(); }}>Turn off</button></div>)}</div></>}
    </Dialog>
  );
}
