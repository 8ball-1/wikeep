import { Download, FileText, Import, KeyRound, Link2Off, Menu as MenuIcon, Star, Users } from 'lucide';
import { useEffect, useRef, useState } from 'preact/hooks';
import { type Me, type Person, ago, api, attempt, bump, count, day, exact, go, keep, loadMe, loadTree, pagePath, set, state, toast, use, useLoad } from './lib.ts';
import { Prose, type Suggestion, SuggestionCard } from './page.tsx';
import { askTemplate, link, newPage, newSpace } from './shell.tsx';
import { Avatar, Choice, Copy, Dialog, Emoji, Field, Form, Icon, Mark, close, confirmThen, open } from './ui.tsx';

export function SmallBar({ title }: { title: string }) {
  return <header class="bar only-small"><button type="button" class="icon-button" aria-label="Open menu" onClick={() => set({ menu: true })}><Icon i={MenuIcon} /></button><strong>{title}</strong></header>;
}
interface Item { id: string; title: string; icon: string; space: string; updatedAt: number; updatedVia: string; updatedBy: Person | null; owner: Person | null; fresh: { state: string; dueAt: number | null } }
const PageRow = ({ p, note }: { p: Item; note?: any }) => <a class="row" {...link(pagePath(p))}><Emoji icon={p.icon} fallback={<Icon i={FileText} />} /><span class="grow"><strong>{p.title}</strong><small>{note ?? <>{p.space}{p.updatedBy ? `, changed by ${p.updatedBy.name}${p.updatedVia === 'ai' ? ' using AI' : ''}` : ''}</>}</small></span><time title={exact(p.updatedAt)}>{ago(p.updatedAt)}</time></a>;

export function Home() {
  const me = use((s) => s.me)!;
  const v = use((s) => s.version['home'] ?? 0);
  const { data, error } = useLoad(() => api<{ recent: Item[]; visited: Item[]; starred: Item[] }>('/home'), [v]);
  const spaces = me.spaces.filter((s) => s.level >= 2);
  const first = spaces[0];
  return (
    <div class="sheet home">
      <p class="label">Team wiki</p>
      <h1>Everything <em>{me.team}</em> knows.</h1>
      {first && <div class="start"><button type="button" class="primary" onClick={() => void newPage(first.id)}>Write a page</button><button type="button" onClick={() => askTemplate(first.id)}>Start from a template</button></div>}
      {error && <p class="error">{error.message}</p>}
      {!me.spaces.length && <p class="empty">{me.user.role === 'guest' ? 'You have not been added to a space yet. Ask the person who invited you.' : <>There are no spaces yet. <button type="button" class="link" onClick={newSpace}>Create one</button></>}</p>}
      {data && <div class="columns">
        <section><h2>Changed lately</h2><div class="rows">{data.recent.map((p) => <PageRow key={p.id} p={p} />)}</div></section>
        <div>
          {data.starred.length > 0 && <section><h2><Icon i={Star} size={16} />Starred</h2><div class="rows">{data.starred.map((p) => <PageRow key={p.id} p={p} note={p.space} />)}</div></section>}
          {data.visited.length > 0 && <section><h2>You opened</h2><div class="rows">{data.visited.map((p) => <PageRow key={p.id} p={p} note={p.space} />)}</div></section>}
        </div>
      </div>}
    </div>
  );
}

export function Care() {
  const v = use((s) => s.version['home'] ?? 0);
  const { data, error, reload } = useLoad(() => api<{ due: Item[]; broken: { id: string; title: string; icon: string; space: string; missing: string[] }[]; suggestions: Suggestion[] }>('/care'), [v]);
  const clean = data && !data.due.length && !data.broken.length && !data.suggestions.length;
  return (
    <div class="sheet">
      <h1>Needs care</h1>
      <p class="lead">Pages that are due for a check, links that go nowhere, and edits waiting for your answer.</p>
      {error && <p class="error">{error.message}</p>}
      {clean && <p class="empty">Everything is in order. To have a page show up here on a schedule, open it and choose “Set up checks”.</p>}
      {data && data.suggestions.length > 0 && <section><h2>Suggested edits</h2>{data.suggestions.map((g) => <SuggestionCard key={g.id} g={g} canEdit onDone={reload} />)}</section>}
      {data && data.due.length > 0 && <section><h2>Due for a check</h2><div class="rows">{data.due.map((p) => <PageRow key={p.id} p={p} note={<><span class={`due-dot ${p.fresh.state}`} />{p.fresh.state === 'due' ? 'Was due' : 'Due'} {ago(p.fresh.dueAt!)}. {p.owner ? `${p.owner.name} looks after it.` : 'No one looks after it.'}</>} />)}</div></section>}
      {data && data.broken.length > 0 && <section><h2>Links that go nowhere</h2><div class="rows">{data.broken.map((b) => <a class="row" key={b.id} {...link(pagePath(b))}><Icon i={Link2Off} /><span class="grow"><strong>{b.title}</strong><small>Points to {b.missing.map((m) => `“${m}”`).join(', ')}</small></span><small>{b.space}</small></a>)}</div></section>}
    </div>
  );
}

// ---------- one space ----------
export function SpaceScreen({ id }: { id: string }) {
  const s = use((x) => x.me!.spaces.find((y) => y.id === id));
  const me = use((x) => x.me!.user);
  const { data: members, reload } = useLoad(() => api<(Person & { role: string; team: string })[]>(`/spaces/${id}/members`), [id]);
  const { data: people } = useLoad(() => api<(Person & { role: string })[]>('/people'), []);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  if (!s) return <div class="sheet"><h1>We could not find that space</h1><a class="button" {...link('/')}>Go home</a></div>;
  const manage = s.level === 3;
  const setRole = async (user: string, role: string | null) => { await attempt(() => api(`/spaces/${id}/members/${user}`, { method: 'PUT', body: { role } })); reload(); void loadMe(); };
  const roles: [string, string][] = [['view', 'Can read'], ['edit', 'Can edit'], ['manage', 'Can manage']];
  const outside = people?.filter((p) => !members?.some((m) => m.id === p.id)) ?? [];
  return (
    <div class="sheet" key={id}>
      <h1><Emoji icon={s.icon} /> {s.name}</h1>
      {s.about && <p class="lead">{s.about}</p>}
      {manage && <section><h2>About this space</h2>
        <Form action="Save" run={async (d) => { await api(`/spaces/${id}`, { method: 'PATCH', body: { name: d.name, icon: d.icon, about: d.about } }); await loadMe(); toast('Saved'); }}>
          <div class="pair"><Field label="Icon" name="icon" defaultValue={s.icon} maxLength={8} class="tiny" /><Field label="Name" name="name" defaultValue={s.name} required maxLength={60} /></div>
          <Field label="What it is for" name="about" defaultValue={s.about} maxLength={200} />
        </Form></section>}
      <section><h2>Who can open it</h2>
        {manage ? <Choice key={`${s.private}${s.teamRole}`} label="Everyone in the team" name="team" value={s.private ? 'none' : s.teamRole} options={[['edit', 'Can read and edit'], ['view', 'Can read only'], ['none', 'Cannot see it (private)']]} hint="Guests only see spaces they are added to." onChange={async (v) => { await attempt(() => api(`/spaces/${id}`, { method: 'PATCH', body: v === 'none' ? { private: true } : { private: false, teamRole: v } }), 'Saved'); void loadMe(); reload(); }} />
          : <p>{s.private ? 'This is a private space.' : `Everyone in the team can ${s.teamRole === 'edit' ? 'read and edit' : 'read'} it.`}</p>}
        <div class="rows">{members?.map((m) => <div class="row" key={m.id}><Avatar who={m} size={30} /><span class="grow"><strong>{m.name}</strong>{m.team === 'guest' && <small>Guest</small>}</span>
          {manage ? <><select aria-label={`What ${m.name} can do`} value={m.role} onChange={(e) => void setRole(m.id, e.currentTarget.value)}>{roles.filter(([v]) => m.team !== 'guest' || v !== 'manage').map(([v, t]) => <option key={v} value={v} selected={v === m.role}>{t}</option>)}</select><button type="button" class="plain" onClick={() => void setRole(m.id, null)}>Remove</button></> : <small>{roles.find(([v]) => v === m.role)?.[1]}</small>}</div>)}</div>
        {manage && outside.length > 0 && <label class="field"><span>Add someone</span><select value="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void setRole(v, 'edit'); }}><option value="">Choose a person</option>{outside.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      </section>
      <section><h2>Bring pages in or take them out</h2>
        {s.level >= 2 && <><p>Import a zip of Markdown files. Folders become pages with pages inside, and links and pictures keep working.</p>
          <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={async (e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!f) return;
            setBusy(`Importing ${f.name}…`);
            const r = await attempt(() => api<{ pages: number; files: number }>(`/spaces/${id}/import`, { raw: f }));
            setBusy('');
            if (r) { toast(`Imported ${count(r.pages, 'page')} and ${count(r.files, 'file')}`); void loadTree(id); }
          }} />
          <button type="button" disabled={!!busy} onClick={() => file.current?.click()}><Icon i={Import} size={16} />{busy || 'Import a zip'}</button>{' '}</>}
        <a class="button" href={`/api/spaces/${id}/export`} download><Icon i={Download} size={16} />Export as Markdown</a>
      </section>
      {manage && <section><h2>Delete this space</h2><p>This deletes every page in it, with their history and files. It cannot be undone.</p>
        <button type="button" class="danger" onClick={() => open(<Dialog title={`Delete “${s.name}”?`}><Form action="Delete space" cancel run={async (d) => { await api(`/spaces/${id}`, { method: 'DELETE', body: { name: d.name } }); close(); await loadMe(); go('/'); toast('Space deleted'); }}><Field label={`Type ${s.name} to confirm`} name="name" required autocomplete="off" autofocus /></Form></Dialog>)}>Delete space</button></section>}
      <p class="quiet">You are signed in as {me.name}.</p>
    </div>
  );
}

// ---------- settings ----------
const ROLES: Record<string, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
export function Settings({ tab }: { tab: string }) {
  const me = use((s) => s.me)!;
  const admin = me.user.role === 'owner' || me.user.role === 'admin';
  const tabs: [string, string][] = [['', 'You'], ['ai', 'AI and keys'], ...(admin ? [['people', 'People'], ['activity', 'Activity']] as [string, string][] : [])];
  return (
    <div class="sheet">
      <h1>Settings</h1>
      <nav class="tabs" aria-label="Settings">{tabs.map(([k, t]) => <a key={k} aria-current={k === tab ? 'page' : undefined} {...link(k ? `/settings/${k}` : '/settings')}>{t}</a>)}</nav>
      {tab === 'ai' ? <Keys me={me} /> : tab === 'people' && admin ? <Folks me={me} /> : tab === 'activity' && admin ? <Activity /> : <You me={me} />}
    </div>
  );
}
function You({ me }: { me: Me }) {
  const [theme, setTheme] = useState(keep.get<string>('theme', ''));
  return (
    <>
      <section><h2>Your name</h2><Form action="Save" run={async (d) => { await api('/me', { method: 'PATCH', body: { name: d.name, color: d.color } }); await loadMe(); toast('Saved'); }}><div class="pair"><Field label="Color" name="color" type="color" defaultValue={me.user.color} class="tiny" /><Field label="Name" name="name" defaultValue={me.user.name} required maxLength={60} /></div><p class="quiet">{me.user.email}</p></Form></section>
      <section><h2>Look</h2><Choice label="Colors" name="theme" value={theme} options={[['', 'Same as this device'], ['light', 'Light'], ['dark', 'Dark']]} onChange={(v) => { setTheme(v); keep.set('theme', v); applyTheme(); }} /></section>
      <section><h2>Password</h2><Form action="Change password" run={async (d) => { await api('/me', { method: 'PATCH', body: { current: d.current, password: d.password } }); toast('Password changed. Other devices are signed out.'); }}><Field label="Current password" name="current" type="password" required autocomplete="current-password" /><Field label="New password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." /></Form></section>
      <p class="quiet">Quillhouse {me.version}</p>
    </>
  );
}
export function applyTheme() { const t = keep.get<string>('theme', ''); if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; bump('theme'); }

const SCOPES: Record<string, string> = { read: 'Read pages', suggest: 'Read, and suggest edits', write: 'Read and write' };
function Keys({ me }: { me: Me }) {
  const { data, reload } = useLoad(() => api<any[]>('/keys'), []);
  const [key, setKey] = useState('');
  const url = `${me.base}/mcp`;
  return (
    <>
      <section><h2>Connect an AI tool</h2>
        <p>AI tools that support MCP can search and read this wiki for you, with exactly the access you have. Create a key for each tool.</p>
        {key ? <>
          <p><strong>Copy this key now.</strong> It is not shown again.</p><Copy text={key} label="Copy key" />
          <h3>Claude Code</h3><Copy text={`claude mcp add --transport http wiki ${url} --header "Authorization: Bearer ${key}"`} label="Copy command" />
          <h3>Cursor, VS Code and others</h3><p>Add a server with this address, and the key as a header named <code>Authorization</code> with the value <code>Bearer</code> and then the key.</p><Copy text={url} label="Copy address" />
          <button type="button" onClick={() => setKey('')}>Done</button>
        </> : <Form action="Create key" run={async (d) => { const r = await api<{ key: string }>('/keys', { body: { name: d.name, scope: d.scope } }); setKey(r.key); reload(); }}>
          <Field label="Name" name="name" required maxLength={60} placeholder="Claude on my laptop" />
          <Choice label="What it may do" name="scope" value="suggest" options={[['read', SCOPES.read!], ['suggest', `${SCOPES.suggest} (a person approves each one)`], ['write', `${SCOPES.write} (changes happen at once)`]]} />
        </Form>}
      </section>
      {data && data.length > 0 && <section><h2>Your keys</h2><div class="rows">{data.map((k) => <div class="row" key={k.id}><Icon i={KeyRound} /><span class="grow"><strong>{k.name}</strong><small>{SCOPES[k.scope]}. {k.used ? `Last used ${ago(k.used)}.` : 'Not used yet.'}</small></span><button type="button" class="plain bad" onClick={() => confirmThen(`Remove “${k.name}”?`, 'The tool using it loses access straight away.', 'Remove key', async () => { await api(`/keys/${k.id}`, { method: 'DELETE' }); reload(); return true; })}>Remove</button></div>)}</div></section>}
    </>
  );
}
function Folks({ me }: { me: Me }) {
  const { data, reload } = useLoad(() => api<any[]>('/people'), []);
  const { data: invites, reload: reloadInvites } = useLoad(() => api<any[]>('/invites'), []);
  const [made, setMade] = useState('');
  const owner = me.user.role === 'owner';
  const change = async (id: string, body: object) => { await attempt(() => api(`/people/${id}`, { method: 'PATCH', body }), 'Saved'); reload(); };
  return (
    <>
      <section><h2>Invite someone</h2>
        {made ? <><p>Send this link to one person. It works once, for 7 days.</p><Copy text={made} label="Copy link" /><button type="button" onClick={() => setMade('')}>Invite someone else</button></>
          : <Form action="Create invite link" run={async (d) => { setMade((await api<{ link: string }>('/invites', { body: { role: d.role } })).link); reloadInvites(); }}><Choice label="They join as" name="role" value="member" options={[['member', 'Member: sees every open space'], ['guest', 'Guest: sees only spaces you add them to'], ...(owner ? [['admin', 'Admin: can also manage people and spaces'] as [string, string]] : [])]} /></Form>}
        {invites && invites.length > 0 && <div class="rows">{invites.map((i) => <div class="row" key={i.id}><Icon i={Users} /><span class="grow"><strong>Unused invite for a {ROLES[i.role]!.toLowerCase()}</strong><small>Made by {i.by}, ends {ago(i.expires)}</small></span><button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/invites/${i.id}`, { method: 'DELETE' })); reloadInvites(); }}>Cancel</button></div>)}</div>}
      </section>
      <section><h2>{data ? count(data.filter((p) => !p.disabled).length, 'person', 'people') : 'People'}</h2><div class="rows">{data?.map((p) => <div class={`row ${p.disabled ? 'off' : ''}`} key={p.id}><Avatar who={p} size={30} /><span class="grow"><strong>{p.name}</strong><small>{p.email}{p.disabled ? ', removed' : ''}</small></span>
        {p.role === 'owner' || p.id === me.user.id || (p.role === 'admin' && !owner) ? <small>{ROLES[p.role]}</small> : p.disabled ? <button type="button" onClick={() => void change(p.id, { disabled: false })}>Let back in</button> : <>
          <select aria-label={`Role for ${p.name}`} value={p.role} onChange={(e) => void change(p.id, { role: e.currentTarget.value })}>{['admin', 'member', 'guest'].filter((r) => r !== 'admin' || owner).map((r) => <option key={r} value={r} selected={r === p.role}>{ROLES[r]}</option>)}</select>
          <button type="button" class="plain bad" onClick={() => confirmThen(`Remove ${p.name}?`, 'They are signed out at once and their keys stop working. What they wrote stays.', 'Remove', async () => { await change(p.id, { disabled: true }); return true; })}>Remove</button></>}</div>)}</div></section>
      <section><h2>Team name</h2><Form action="Save" run={async (d) => { await api('/team', { method: 'PATCH', body: { name: d.name } }); await loadMe(); toast('Saved'); }}><Field label="Name" name="name" defaultValue={me.team} required maxLength={60} /></Form></section>
    </>
  );
}
const DID: Record<string, string> = {
  login: 'Signed in', 'login.failed': 'Failed sign-in', 'person.joined': 'Joined', 'person.role': 'Changed a role', 'person.removed': 'Removed a person', 'person.returned': 'Let a person back in', 'invite.created': 'Created an invite',
  'key.created': 'Created a key', 'key.removed': 'Removed a key', 'space.created': 'Created a space', 'space.private': 'Made a space private', 'space.open': 'Opened a space to the team', 'space.deleted': 'Deleted a space', 'space.member': 'Changed who can open a space', 'space.exported': 'Exported a space', 'space.imported': 'Imported pages',
  'share.created': 'Created a public link', 'share.removed': 'Turned off a public link', 'page.erased': 'Deleted a page forever', 'password.changed': 'Changed their password', 'password.reset': 'Password reset on the server',
};
function Activity() {
  const { data } = useLoad(() => api<any[]>('/activity'), []);
  return <section><p>Sign-ins and changes to access. Edits are in each page’s history.</p><div class="table"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th><th>Address</th></tr></thead><tbody>{data?.map((a, n) => <tr key={n}><td title={exact(a.at)}>{ago(a.at)}</td><td>{a.who ?? ''}</td><td>{DID[a.action] ?? a.action}</td><td>{a.detail}</td><td>{a.ip}</td></tr>)}</tbody></table></div></section>;
}

// ---------- before signing in ----------
function Door({ title, children }: { title: any; children: any }) {
  return <main class="door"><div class="door-card"><Mark size={38} /><h1>{title}</h1>{children}</div></main>;
}
const start = async () => { await loadMe(); };
export function Login({ team }: { team: string }) {
  return <Door title={<>Sign in to <em>{team}.</em></>}><Form action="Sign in" run={async (d) => { await api('/login', { body: d }); await start(); }}><Field label="Email" name="email" type="email" required autocomplete="username" autofocus /><Field label="Password" name="password" type="password" required autocomplete="current-password" /></Form><p class="quiet">Forgot it? Whoever runs this wiki can set a new one.</p></Door>;
}
export function Setup() {
  const code = new URLSearchParams(location.search).get('code') ?? '';
  return <Door title={<>Set up your <em>wiki.</em></>}>{!code && <p>Open the full link shown in the window where Quillhouse is running. It has a code that proves this wiki is yours.</p>}
    <Form action="Create the wiki" run={async (d) => { await api('/setup', { body: d }); go('/', true); await start(); }}>
      {code ? <input type="hidden" name="code" value={code} /> : <Field label="Setup code" name="code" required autocomplete="off" />}
      <Field label="Team name" name="team" required maxLength={60} autofocus placeholder="Northwind" /><Field label="Your name" name="name" required maxLength={60} autocomplete="name" /><Field label="Email" name="email" type="email" required autocomplete="username" /><Field label="Password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." />
    </Form></Door>;
}
export function Join({ token }: { token: string }) {
  const { data, error } = useLoad(() => api<{ team: string; from: string }>(`/invite/${token}`), [token]);
  if (error) return <Door title="This invite does not work"><p>{error.message}</p><a class="button" href="/">Go to sign in</a></Door>;
  if (!data) return null;
  return <Door title={<>Join <em>{data.team}.</em></>}><p>{data.from} invited you.</p><Form action="Join" run={async (d) => { await api(`/invite/${token}`, { body: d }); go('/', true); await start(); }}><Field label="Your name" name="name" required maxLength={60} autocomplete="name" autofocus /><Field label="Email" name="email" type="email" required autocomplete="username" /><Field label="Password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." /></Form></Door>;
}

// ---------- public links ----------
export function Shared({ id, page }: { id: string; page: string }) {
  const { data, error, reload } = useLoad(() => api<any>(`/shared/${id}${page ? `?page=${page}` : ''}`), [id, page]);
  useEffect(() => { if (data) document.title = data.page.title; }, [data]);
  if (error?.status === 401) return <Door title="This page needs a password"><Form action="Open page" run={async (d) => { await api(`/shared/${id}`, { body: d }); reload(); }}><Field label="Password" name="password" type="password" required autofocus autocomplete="off" /></Form></Door>;
  if (error) return <Door title="This link does not work"><p>{error.message}</p></Door>;
  if (!data) return null;
  const walk = (parent: string | null): any => { const kids = data.tree.filter((t: any) => t.parent === parent); return kids.length ? <ul>{kids.map((t: any) => <li key={t.id}><a aria-current={t.id === data.page.id ? 'page' : undefined} {...link(`/s/${id}${t.id === data.root ? '' : `?page=${t.id}`}`)}><Emoji icon={t.icon} />{t.title}</a>{walk(t.id)}</li>)}</ul> : null; };
  const inside = new Set(data.tree.map((t: any) => t.id));
  return (
    <div class="shared">
      <header><strong>{data.team}</strong></header>
      <div class="shared-grid">{data.tree.length > 1 && <nav aria-label="Pages">{walk(null)}</nav>}
        <main class="paper"><h1 class="title">{data.page.icon && <Emoji icon={data.page.icon} />}{data.page.title}</h1><p class="byline">Updated {day(data.page.updatedAt)}</p><Prose key={data.page.id} body={data.page.body} filesFrom={`/s/${id}`} pageLink={(p) => (inside.has(p) ? `/s/${id}?page=${p}` : `/p/${p}`)} /></main></div>
      <footer>Made with <a href="https://github.com/uniqueopensource/quillhouse" rel="noopener">Quillhouse</a></footer>
    </div>
  );
}
export { state };
