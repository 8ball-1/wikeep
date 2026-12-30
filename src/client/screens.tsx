import { Download, FileText, Import, KeyRound, Link2Off, Menu as MenuIcon, Star, Users } from 'lucide';
import { useEffect, useRef, useState } from 'preact/hooks';
import { LANGUAGES, type Me, type Person, ago, api, attempt, bump, count, day, exact, go, keep, loadMe, loadPlugins, loadTree, pagePath, set, state, t, toast, tx, use, useLoad } from './lib.ts';
import { Prose, type Suggestion, SuggestionCard } from './page.tsx';
import { askTemplate, link, newPage, newSpace } from './shell.tsx';
import { ChatSettings, ExtraSettings, Groups, SignInSettings, WikiSettings } from './admin.tsx';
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
      <h1>{tx('Everything {0} knows.', <em>{me.team}</em>)}</h1>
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
  const { data: spaceGroups, reload: reloadGroups } = useLoad(() => api<{ id: string; name: string; role: string; size: number }[]>(`/spaces/${id}/groups`), [id]);
  const { data: allGroups } = useLoad(() => api<{ id: string; name: string }[]>('/groups'), []);
  const groupRole = async (g: string, role: string | null) => { await attempt(() => api(`/spaces/${id}/groups/${g}`, { method: 'PUT', body: { role } })); reloadGroups(); void loadMe(); };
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
        {spaceGroups && spaceGroups.length > 0 && <div class="rows">{spaceGroups.map((g) => <div class="row" key={g.id}><Icon i={Users} /><span class="grow"><strong>{g.name}</strong><small>{count(g.size, 'Group of {0} person', 'Group of {0} people')}</small></span>{manage ? <><select aria-label={`What ${g.name} can do`} value={g.role} onChange={(e) => void groupRole(g.id, e.currentTarget.value)}>{roles.map(([v, label]) => <option key={v} value={v} selected={v === g.role}>{label}</option>)}</select><button type="button" class="plain" onClick={() => void groupRole(g.id, null)}>Remove</button></> : <small>{roles.find(([v]) => v === g.role)?.[1]}</small>}</div>)}</div>}
        <div class="rows">{members?.map((m) => <div class="row" key={m.id}><Avatar who={m} size={30} /><span class="grow"><strong>{m.name}</strong>{m.team === 'guest' && <small>Guest</small>}</span>
          {manage ? <><select aria-label={`What ${m.name} can do`} value={m.role} onChange={(e) => void setRole(m.id, e.currentTarget.value)}>{roles.filter(([v]) => m.team !== 'guest' || v !== 'manage').map(([v, label]) => <option key={v} value={v} selected={v === m.role}>{label}</option>)}</select><button type="button" class="plain" onClick={() => void setRole(m.id, null)}>Remove</button></> : <small>{roles.find(([v]) => v === m.role)?.[1]}</small>}</div>)}</div>
        {manage && outside.length > 0 && <label class="field"><span>Add someone</span><select value="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void setRole(v, 'edit'); }}><option value="">Choose a person</option>{outside.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        {manage && allGroups && allGroups.length > (spaceGroups?.length ?? 0) && <label class="field"><span>Add a group</span><select value="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void groupRole(v, 'edit'); }}><option value="">Choose a group</option>{allGroups.filter((g) => !spaceGroups?.some((x) => x.id === g.id)).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
      </section>
      <section><h2>Bring pages in or take them out</h2>
        {s.level >= 2 && <><p>Import Word, HTML or Markdown files, or a zip of Markdown from another notes app. Folders become pages with pages inside, and links and pictures keep working.</p>
          <input ref={file} type="file" multiple accept=".zip,.docx,.html,.htm,.md,.txt" hidden onChange={async (e) => {
            const list = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = '';
            const f = list[0];
            if (!f) return;
            setBusy(`Importing ${f.name}…`);
            const r = await attempt(async () => api<{ pages: number; files: number }>(`/spaces/${id}/import`, { raw: list.length === 1 && /\.zip$/i.test(f.name) ? f : await (await import('./convert.ts')).toZip(list) }));
            setBusy('');
            if (r) { toast(count(r.pages, 'Imported {0} page', 'Imported {0} pages')); void loadTree(id); }
          }} />
          <button type="button" disabled={!!busy} onClick={() => file.current?.click()}><Icon i={Import} size={16} />{busy || 'Import files'}</button>{' '}</>}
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
  const tabs: [string, string][] = [['', 'You'], ['ai', 'AI and keys'], ...(admin ? [['people', 'People'], ['wiki', 'Wiki'], ['chat', 'Chat apps']] as [string, string][] : []), ...(me.user.role === 'owner' ? [['signin', 'Sign-in'], ['extras', 'Add-ons']] as [string, string][] : []), ...(admin ? [['activity', 'Activity']] as [string, string][] : [])];
  return (
    <div class="sheet">
      <h1>Settings</h1>
      <nav class="tabs" aria-label="Settings">{tabs.map(([k, label]) => <a key={k} aria-current={k === tab ? 'page' : undefined} {...link(k ? `/settings/${k}` : '/settings')}>{label}</a>)}</nav>
      {tab === 'ai' ? <Keys me={me} /> : tab === 'people' && admin ? <><Folks me={me} /><Groups /></> : tab === 'wiki' && admin ? <WikiSettings /> : tab === 'chat' && admin ? <ChatSettings me={me} /> : tab === 'signin' && me.user.role === 'owner' ? <SignInSettings me={me} /> : tab === 'extras' && me.user.role === 'owner' ? <ExtraSettings /> : tab === 'activity' && admin ? <Activity /> : <You me={me} />}
    </div>
  );
}
function You({ me }: { me: Me }) {
  const [theme, setTheme] = useState(keep.get<string>('theme', ''));
  return (
    <>
      <section><h2>Your name</h2><Form action="Save" run={async (d) => { await api('/me', { method: 'PATCH', body: { name: d.name, color: d.color } }); await loadMe(); toast('Saved'); }}><div class="pair"><Field label="Color" name="color" type="color" defaultValue={me.user.color} class="tiny" /><Field label="Name" name="name" defaultValue={me.user.name} required maxLength={60} /></div><p class="quiet">{me.user.email}</p></Form></section>
      <section><h2>Look</h2><Choice label="Colors" name="theme" value={theme} options={[['', 'Same as this device'], ['light', 'Light'], ['dark', 'Dark']]} onChange={(v) => { setTheme(v); keep.set('theme', v); applyTheme(); }} /><Choice label="Language" name="lang" value={me.user.lang} options={[['', 'Same as this browser'], ...Object.entries(LANGUAGES)]} onChange={async (v) => { await attempt(() => api('/me', { method: 'PATCH', body: { lang: v } })); location.reload(); }} /></section>
      {me.canMail && <section><h2>Email</h2><label class="check"><input type="checkbox" checked={me.user.emailNotices} onChange={async (e) => { await attempt(() => api('/me', { method: 'PATCH', body: { emailNotices: e.currentTarget.checked } }), 'Saved'); void loadMe(); }} /><span>Email me about notices I have not seen<small>Sent a few minutes later, all in one email.</small></span></label></section>}
      {me.user.hasPassword && <section><h2>Password</h2><Form action="Change password" run={async (d) => { await api('/me', { method: 'PATCH', body: { current: d.current, password: d.password } }); toast('Password changed. Other devices are signed out.'); }}><Field label="Current password" name="current" type="password" required autocomplete="current-password" /><Field label="New password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." /></Form></section>}
      <TwoStep me={me} />
      <Links />
      <p class="quiet">Quillhouse {me.version}</p>
    </>
  );
}
function TwoStep({ me }: { me: Me }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  if (!me.user.hasPassword) return null;
  const Start = () => {
    const { data } = useLoad(() => api<{ key: string; uri: string }>('/me/two-step/start', { method: 'POST' }), []);
    const [qr, setQr] = useState('');
    useEffect(() => { if (data) void import('uqr').then(({ renderSVG }) => setQr(renderSVG(data.uri, { border: 1 }))); }, [data]);
    return (
      <Dialog title="Turn on two-step sign-in">
        <p>Scan this with an authenticator app, such as Google Authenticator, 1Password or Aegis.</p>
        <div class="qr" dangerouslySetInnerHTML={{ __html: qr }} />
        {data && <><p class="quiet">Cannot scan it? Type this key into the app instead:</p><Copy text={data.key} />
          <Form action="Turn on" cancel run={async (d) => { const r = await api<{ codes: string[] }>('/me/two-step', { body: { key: data.key, code: d.code, password: d.password } }); setCodes(r.codes); close(); void loadMe(); }}><Field label="Code from the app" name="code" required inputMode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" /><Field label="Current password" name="password" type="password" required autocomplete="current-password" /></Form></>}
      </Dialog>
    );
  };
  return (
    <section><h2>Two-step sign-in</h2>
      {codes ? <><p><strong>Save these recovery codes now.</strong> Each one lets you in once if you lose your phone. They are not shown again.</p><pre class="codes">{codes.join('\n')}</pre><button type="button" onClick={() => void navigator.clipboard?.writeText(codes.join('\n')).then(() => toast('Copied'))}>Copy codes</button> <button type="button" onClick={() => setCodes(null)}>I saved them</button></>
        : me.user.twoStep ? <><p>On. You need a code from your phone to sign in with your password.</p><button type="button" onClick={() => open(<Dialog title="Turn off two-step sign-in?"><Form action="Turn off" cancel run={async (d) => { await api('/me/two-step', { method: 'DELETE', body: { password: d.password } }); close(); void loadMe(); }}><Field label="Current password" name="password" type="password" required autocomplete="current-password" /></Form></Dialog>)}>Turn off</button></>
          : <><p>Ask for a code from your phone as well as your password.</p><button type="button" onClick={() => open(<Start />)}>Turn on</button></>}
    </section>
  );
}
function Links() {
  const { data, reload } = useLoad(() => api<{ id: string; name: string; on: boolean }[]>('/me/links'), []);
  if (!data?.length) return null;
  return <section><h2>Other ways to sign in</h2><div class="rows">{data.map((l) => <div class="row" key={l.id}><Icon i={KeyRound} /><span class="grow"><strong>{l.name}</strong><small>{l.on ? 'Connected' : 'Not connected'}</small></span>{l.on ? <button type="button" class="plain" onClick={async () => { await attempt(() => api(`/me/links/${l.id}`, { method: 'DELETE' })); reload(); }}>Disconnect</button> : <a class="button" href={`/api/sso/${l.id}`}>Connect</a>}</div>)}</div></section>;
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
  const [sent, setSent] = useState('');
  const owner = me.user.role === 'owner';
  const change = async (id: string, body: object) => { await attempt(() => api(`/people/${id}`, { method: 'PATCH', body }), 'Saved'); reload(); };
  return (
    <>
      <section><h2>Invite someone</h2>
        {made ? <><p>{sent ? t('Sent to {0}. You can also give them this link yourself.', sent) : 'Send this link to one person. It works once, for 7 days.'}</p><Copy text={made} label="Copy link" /><button type="button" onClick={() => setMade('')}>Invite someone else</button></>
          : <Form action="Create invite" run={async (d) => { const r = await api<{ link: string; sent: string }>('/invites', { body: { role: d.role, email: d.email || undefined } }); setSent(r.sent); setMade(r.link); reloadInvites(); }}>{me.canMail && <Field label="Email the invite to" name="email" type="email" placeholder="sam@example.com" hint="Leave empty to get a link instead." />}<Choice label="They join as" name="role" value="member" options={[['member', 'Member: sees every open space'], ['guest', 'Guest: sees only spaces you add them to'], ...(owner ? [['admin', 'Admin: can also manage people and spaces'] as [string, string]] : [])]} /></Form>}
        {invites && invites.length > 0 && <div class="rows">{invites.map((i) => <div class="row" key={i.id}><Icon i={Users} /><span class="grow"><strong>Unused invite for a {ROLES[i.role]!.toLowerCase()}</strong><small>Made by {i.by}, ends {ago(i.expires)}</small></span><button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/invites/${i.id}`, { method: 'DELETE' })); reloadInvites(); }}>Cancel</button></div>)}</div>}
      </section>
      <section><h2>{data ? count(data.filter((p) => !p.disabled).length, '{0} person', '{0} people') : 'People'}</h2><div class="rows">{data?.map((p) => <div class={`row ${p.disabled ? 'off' : ''}`} key={p.id}><Avatar who={p} size={30} /><span class="grow"><strong><a class="name-link" {...link(`/person/${p.id}`)}>{p.name}</a></strong><small>{p.email}{p.disabled ? ', removed' : ''}</small></span>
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
  'share.created': 'Created a public link', 'share.removed': 'Turned off a public link', 'page.erased': 'Deleted a page forever', 'password.changed': 'Changed their password', 'twostep.on': 'Turned on two-step sign-in', 'twostep.off': 'Turned off two-step sign-in', 'signin.linked': 'Connected another way to sign in', 'settings.changed': 'Changed a setting',
  'group.created': 'Created a group', 'group.deleted': 'Deleted a group', 'group.member': 'Changed who is in a group', 'hook.created': 'Added a chat app', 'hook.removed': 'Removed a chat app', 'plugin.added': 'Added a plugin', 'plugin.removed': 'Removed a plugin', 'plugin.on': 'Switched on a plugin', 'plugin.off': 'Switched off a plugin', 'password.reset': 'Password reset on the server',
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
const said = (() => { const m = /(?:^|; )qh_say=([^;]*)/.exec(document.cookie)?.[1]; if (m) document.cookie = 'qh_say=; Path=/; Max-Age=0'; return m ? decodeURIComponent(m) : ''; })();
export function Login({ me }: { me: Me }) {
  const [first, setFirst] = useState<Record<string, string> | null>(null);
  const [forgot, setForgot] = useState('');
  const title = <>{tx('Sign in to {0}', <em>{me.team}.</em>)}</>;
  if (forgot) return <Door title="Set a new password">{forgot === 'sent' ? <p>If that address has an account here, an email is on its way. The link in it works for one hour.</p> : <Form action="Email me a link" run={async (d) => { await api('/forgot', { body: d }); setForgot('sent'); }}><Field label="Email" name="email" type="email" required autocomplete="username" autofocus /></Form>}<button type="button" class="link" onClick={() => setForgot('')}>Back to sign in</button></Door>;
  if (first) return <Door title="One more step"><Form action="Sign in" run={async (d) => { await api('/login', { body: { ...first, code: d.code } }); await start(); }}><Field label="Code from your authenticator app" name="code" required autofocus autocomplete="one-time-code" hint="Lost your phone? Type one of your recovery codes." /></Form><button type="button" class="link" onClick={() => setFirst(null)}>Back</button></Door>;
  return (
    <Door title={title}>
      {said && <p class="error" role="alert">{t(said)}</p>}
      {me.ways!.map((w) => <a class="button wide" key={w.id} href={`/api/sso/${w.id}`}>{t('Continue with {0}', w.name)}</a>)}
      {me.ways!.length > 0 && <p class="or"><span>or</span></p>}
      <Form action="Sign in" run={async (d) => { const r = await api<{ needCode?: boolean }>('/login', { body: d }); if (r.needCode) setFirst(d); else await start(); }}><Field label={me.directory ? 'Email or work name' : 'Email'} name="email" {...(me.directory ? { type: 'text' as const } : { type: 'email' as const })} required autocomplete="username" autofocus={!me.ways!.length} /><Field label="Password" name="password" type="password" required autocomplete="current-password" /></Form>
      {me.canReset ? <button type="button" class="link" onClick={() => setForgot('ask')}>Forgot your password?</button> : <p class="quiet">Forgot it? Whoever runs this wiki can set a new one.</p>}
    </Door>
  );
}
export function Reset({ token }: { token: string }) {
  const [done, setDone] = useState(false);
  return <Door title="Set a new password">{done ? <><p>Your new password is set. You are signed out everywhere else.</p><a class="button" href="/">Go to sign in</a></> : <Form action="Save password" run={async (d) => { await api(`/reset/${token}`, { body: { password: d.password } }); setDone(true); }}><Field label="New password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." autofocus /></Form>}</Door>;
}
export function Setup() {
  const code = new URLSearchParams(location.search).get('code') ?? '';
  return <Door title={<>{tx('Set up your {0}', <em>wiki.</em>)}</>}>{!code && <p>Open the full link shown in the window where Quillhouse is running. It has a code that proves this wiki is yours.</p>}
    <Form action="Create the wiki" run={async (d) => { await api('/setup', { body: d }); go('/', true); await start(); }}>
      {code ? <input type="hidden" name="code" value={code} /> : <Field label="Setup code" name="code" required autocomplete="off" />}
      <Field label="Team name" name="team" required maxLength={60} autofocus placeholder="Northwind" /><Field label="Your name" name="name" required maxLength={60} autocomplete="name" /><Field label="Email" name="email" type="email" required autocomplete="username" /><Field label="Password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." />
    </Form></Door>;
}
export function Join({ token }: { token: string }) {
  const { data, error } = useLoad(() => api<{ team: string; from: string }>(`/invite/${token}`), [token]);
  if (error) return <Door title="This invite does not work"><p>{error.message}</p><a class="button" href="/">Go to sign in</a></Door>;
  if (!data) return null;
  return <Door title={<>{tx('Join {0}', <em>{data.team}.</em>)}</>}><p>{data.from} invited you.</p><Form action="Join" run={async (d) => { await api(`/invite/${token}`, { body: d }); go('/', true); await start(); }}><Field label="Your name" name="name" required maxLength={60} autocomplete="name" autofocus /><Field label="Email" name="email" type="email" required autocomplete="username" /><Field label="Password" name="password" type="password" required minLength={10} autocomplete="new-password" hint="At least 10 characters." /></Form></Door>;
}

// ---------- public links ----------
export function Shared({ id, page }: { id: string; page: string }) {
  const { data, error, reload } = useLoad(() => api<any>(`/shared/${id}${page ? `?page=${page}` : ''}`), [id, page]);
  useEffect(() => { if (data) { document.title = data.page.title; void loadPlugins(data); } }, [data]);
  if (error?.status === 401) return <Door title="This page needs a password"><Form action="Open page" run={async (d) => { await api(`/shared/${id}`, { body: d }); reload(); }}><Field label="Password" name="password" type="password" required autofocus autocomplete="off" /></Form></Door>;
  if (error) return <Door title="This link does not work"><p>{error.message}</p></Door>;
  if (!data) return null;
  const walk = (parent: string | null): any => { const kids = data.tree.filter((x: any) => x.parent === parent); return kids.length ? <ul>{kids.map((x: any) => <li key={x.id}><a aria-current={x.id === data.page.id ? 'page' : undefined} {...link(`/s/${id}${x.id === data.root ? '' : `?page=${x.id}`}`)}><Emoji icon={x.icon} />{x.title}</a>{walk(x.id)}</li>)}</ul> : null; };
  const inside = new Set(data.tree.map((x: any) => x.id));
  return (
    <div class="shared">
      <header><strong>{data.team}</strong></header>
      <div class="shared-grid">{data.tree.length > 1 && <nav aria-label="Pages">{walk(null)}</nav>}
        <main class="paper"><h1 class="title">{data.page.icon && <Emoji icon={data.page.icon} />}{data.page.title}</h1><p class="byline">Updated {day(data.page.updatedAt)}</p><Prose key={data.page.id} body={data.page.body} filesFrom={`/s/${id}`} pageLink={(p) => (inside.has(p) ? `/s/${id}?page=${p}` : `/p/${p}`)} /></main></div>
      <footer>{tx('Made with {0}', <a href="https://github.com/uniqueopensource/quillhouse" rel="noopener">Quillhouse</a>)}</footer>
    </div>
  );
}
export { state };
