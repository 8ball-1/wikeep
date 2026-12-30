import { Download, Globe, KeyRound, Mail as MailIcon, Plug, Upload, Users } from 'lucide';
import { useRef, useState } from 'preact/hooks';
import { type Me, type Person, ago, api, attempt, count, loadMe, size, toast, useLoad } from './lib.ts';
import { Avatar, Check, Choice, Copy, Dialog, Field, Form, Icon, close, confirmThen, open } from './ui.tsx';

const put = (part: string, body: object = {}) => api(`/admin/${part}`, { method: 'PUT', body });
const kept = (set: boolean) => (set ? '••••••••  (saved)' : '');

// ---------- the wiki itself ----------
export function WikiSettings() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  if (!a) return null;
  return (
    <>
      <section><h2>At a glance</h2><dl class="facts"><div><dt>Pages</dt><dd>{a.counts.pages.toLocaleString()}</dd></div><div><dt>People</dt><dd>{a.counts.people}</dd></div><div><dt>Active this month</dt><dd>{a.counts.active}</dd></div><div><dt>Saved versions</dt><dd>{a.counts.versions.toLocaleString()}</dd></div><div><dt>Files</dt><dd>{a.counts.files} ({size(a.counts.bytes)})</dd></div></dl></section>
      <section><h2>Address</h2><p>Emails and chat messages link to this address.</p>{a.baseFixed ? <p><code>{a.base}</code></p> : <Form action="Save" run={async (d) => { await put('base', { base: d.base }); toast('Saved'); reload(); }}><Field label="Address people use" name="base" type="url" required defaultValue={a.base} placeholder="https://wiki.example.com" /></Form>}</section>
      <section><h2>Email</h2><p>Used for invites, forgotten passwords and notices. Any mail service that offers SMTP works.</p>
        <Form action="Save" run={async (d) => { await put('mail', { host: d.host, port: Number(d.port), secure: d.secure === 'tls', user: d.user, password: d.password, from: d.from }); await loadMe(); toast('Saved'); reload(); }}>
          <div class="pair"><Field label="Mail server" name="host" defaultValue={a.mail.host} placeholder="smtp.example.com" /><Field label="Port" name="port" type="number" defaultValue={String(a.mail.port)} class="tiny" /></div>
          <Choice label="Connection" name="secure" value={a.mail.secure ? 'tls' : 'auto'} options={[['auto', 'Start plain, then encrypt (port 587)'], ['tls', 'Encrypted from the start (port 465)']]} />
          <div class="pair"><Field label="User name" name="user" defaultValue={a.mail.user} autocomplete="off" /><Field label="Password" name="password" type="password" placeholder={kept(a.mail.passwordSet)} autocomplete="new-password" /></div>
          <Field label="Emails come from" name="from" defaultValue={a.mail.from} placeholder="Our wiki <wiki@example.com>" />
        </Form>
        {a.mail.host && <button type="button" onClick={() => attempt(() => put('mailtest'), 'Sent. Look in your inbox.')}><Icon i={MailIcon} size={16} />Send me a test</button>}</section>
      <section><h2>Daily copies</h2><p>Keeps full copies in <code>{a.copies.where}</code>. Put them on another disk or computer too.</p>
        <Form action="Save" run={async (d) => { await put('copies', { daily: !!d.daily, keep: Number(d.keep) }); toast('Saved'); reload(); }}><Check label="Make a copy every day" name="daily" checked={a.copies.daily} /><Field label="Copies to keep" name="keep" type="number" min={1} max={365} defaultValue={String(a.copies.keep)} class="tiny" /></Form>
        <p class="quiet">{a.copies.have.length ? count(a.copies.have.length, '{0} copy. The newest is from {1}.', '{0} copies. The newest is from {1}.', a.copies.have[0]) : 'No copies yet.'}</p>
        <button type="button" onClick={async () => { await attempt(() => put('copynow'), 'Copied'); reload(); }}><Icon i={Download} size={16} />Make a copy now</button></section>
    </>
  );
}

// ---------- chat apps and webhooks ----------
const KINDS: [string, string][] = [['slack', 'Slack'], ['mattermost', 'Mattermost'], ['discord', 'Discord'], ['teams', 'Microsoft Teams'], ['webhook', 'Your own program (webhook)']];
const EVENTS: [string, string][] = [['created', 'A new page'], ['changed', 'A page changes'], ['comment', 'A comment'], ['suggestion', 'A suggested edit'], ['due', 'A page is due for a check']];
export function ChatSettings({ me }: { me: Me }) {
  const { data, reload } = useLoad(() => api<any[]>('/hooks'), []);
  const owner = me.user.role === 'owner';
  const { data: a, reload: again } = useLoad(() => api<any>('/admin'), []);
  const [key, setKey] = useState('');
  return (
    <>
      <section><h2>Send news to chat</h2><p>Make an “incoming webhook” in your chat app, then paste its address here.</p>
        {key ? <><p><strong>Copy this secret now.</strong> Your program uses it to check that messages really come from this wiki.</p><Copy text={key} label="Copy secret" /><button type="button" onClick={() => setKey('')}>Done</button></> :
          <Form action="Add" run={async (d) => { const r = await api<{ secret: string }>('/hooks', { body: { kind: d.kind, name: d.name, url: d.url, space: d.space || null, events: EVENTS.map(([e]) => e).filter((e) => d[e]) } }); if (r.secret) setKey(r.secret); toast('Added'); reload(); }}>
            <div class="pair"><Choice label="Where" name="kind" options={KINDS} /><Field label="Name" name="name" required maxLength={60} placeholder="#docs" /></div>
            <Field label="Webhook address" name="url" type="url" required placeholder="https://hooks.slack.com/services/…" autocomplete="off" />
            <Choice label="About" name="space" options={[['', 'Every space that is open to the team'], ...me.spaces.filter((s) => s.level === 3).map((s) => [s.id, s.name] as [string, string])]} hint="Private spaces are never included unless you choose one here." />
            <fieldset><legend>Send a message for</legend>{EVENTS.map(([e, label]) => <Check key={e} name={e} label={label} checked={e !== 'changed'} />)}</fieldset>
          </Form>}
        <div class="rows">{data?.map((h) => <div class="row" key={h.id}><Icon i={Globe} /><span class="grow"><strong>{h.name}</strong><small>{KINDS.find(([k]) => k === h.kind)?.[1]}{h.space_name ? `, ${h.space_name}` : ''}. {h.at ? (h.result === 'ok' ? `Last message ${ago(h.at)}.` : <span class="error">{h.result}.</span>) : 'Nothing sent yet.'}</small></span><button type="button" onClick={async () => { await attempt(() => api(`/hooks/${h.id}/test`, { method: 'POST' }), 'Sent'); reload(); }}>Test</button><button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/hooks/${h.id}`, { method: 'DELETE' })); reload(); }}>Remove</button></div>)}</div>
      </section>
      {owner && a && <section><h2>Search from Slack</h2><p>Make a Slack app with a “slash command” called <code>/wiki</code> that points to the address below, then paste the app’s signing secret. It finds pages in spaces that are open to the team.</p>
        <Copy text={`${me.base}/api/slack/command`} label="Copy address" />
        <Form action="Save" run={async (d) => { await put('slack', { secret: d.secret }); toast('Saved'); again(); }}><Field label="Signing secret" name="secret" type="password" autocomplete="new-password" placeholder={kept(a.slack)} hint="Save it empty to switch this off." /></Form></section>}
    </>
  );
}

// ---------- ways to sign in ----------
const PRESETS: Record<string, { name: string; kind: string; issuer: string; help: string }> = {
  google: { name: 'Google', kind: 'oidc', issuer: 'https://accounts.google.com', help: 'Make an OAuth client of type “Web application” in the Google Cloud console.' },
  microsoft: { name: 'Microsoft', kind: 'oidc', issuer: 'https://login.microsoftonline.com/YOUR-TENANT-ID/v2.0', help: 'Register an app in Microsoft Entra, then put your tenant ID in the address.' },
  github: { name: 'GitHub', kind: 'github', issuer: '', help: 'Make an OAuth app in your GitHub organization’s developer settings.' },
  other: { name: '', kind: 'oidc', issuer: '', help: 'Works with Okta, Keycloak, Authentik, Auth0, GitLab, Zitadel and anything else that speaks OpenID Connect.' },
};
export function SignInSettings({ me }: { me: Me }) {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  if (!a) return null;
  const save = async (list: any[], only = a.ssoOnly) => { await put('sso', { list, only }); toast('Saved'); reload(); };
  const edit = (p: any, preset: string) => {
    const was = p ?? PRESETS[preset];
    open(
      <Dialog title={p ? was.name : 'Add a way to sign in'}>
        {!p && <p>{PRESETS[preset]!.help}</p>}
        {p ? <><p>Give the provider this return address:</p><Copy text={`${me.base}/api/sso/${p.id}/back`} label="Copy address" /></> : <p class="quiet">After you add it, you get a return address to give the provider.</p>}
        <Form action="Save" cancel run={async (d) => { const next = { id: p?.id, kind: was.kind, name: d.name, issuer: d.issuer ?? '', clientId: d.clientId, clientSecret: d.clientSecret, join: !!d.join, trustEmail: !!d.trustEmail, domains: (d.domains ?? '').split(/[\s,]+/).filter(Boolean) }; await save(p ? a.sso.map((x: any) => (x.id === p.id ? next : x)) : [...a.sso, next]); close(); if (!p) toast('Added. Now open it to get the return address.'); }}>
          <Field label="Name on the button" name="name" required maxLength={40} defaultValue={was.name} />
          {was.kind === 'oidc' && <Field label="Provider address" name="issuer" type="url" required defaultValue={was.issuer} placeholder="https://company.okta.com" />}
          <Field label="Client ID" name="clientId" required defaultValue={p?.clientId ?? ''} autocomplete="off" />
          <Field label="Client secret" name="clientSecret" type="password" required={!p} placeholder={kept(!!p?.clientSecretSet)} autocomplete="new-password" />
          <Check label="New people can join by themselves" name="join" checked={p?.join} hint="If off, only people who already have an account can use this." />
          <Field label="Only these email domains" name="domains" defaultValue={(p?.domains ?? []).join(', ')} placeholder="example.com" hint="Leave empty to allow any address." />
          {was.kind === 'oidc' && <Check label="Our company controls every address at this provider" name="trustEmail" checked={p?.trustEmail} hint="Turn this on for your own Okta, Keycloak or single Microsoft tenant. Leave it off for anything the public can join." />}
        </Form>
      </Dialog>);
  };
  const d = a.directory;
  return (
    <>
      <section><h2>Single sign-on</h2><p>Let people sign in with an account they already have at work.</p>
        <div class="start">{Object.entries(PRESETS).map(([k, p]) => <button type="button" key={k} onClick={() => edit(null, k)}>{p.name || 'OpenID Connect'}</button>)}</div>
        {a.sso.length > 0 && <div class="rows spaced">{a.sso.map((p: any) => <div class="row" key={p.id}><Icon i={KeyRound} /><span class="grow"><strong>{p.name}</strong><small>{p.join ? 'New people can join' : 'Only people with an account'}{p.domains.length ? `, ${p.domains.join(', ')}` : ''}</small></span><button type="button" onClick={() => edit(p, 'other')}>Open</button><button type="button" class="plain bad" onClick={() => confirmThen(`Remove ${p.name}?`, 'People who only sign in this way will need a new password.', 'Remove', async () => { await save(a.sso.filter((x: any) => x.id !== p.id)); return true; })}>Remove</button></div>)}</div>}
        {a.sso.length > 0 && <label class="check"><input type="checkbox" checked={a.ssoOnly} onChange={(e) => attempt(() => save(a.sso, e.currentTarget.checked))} /><span>Turn off passwords<small>Everyone except you must use single sign-on. You keep your password so you can never be locked out.</small></span></label>}
      </section>
      <section><h2>Company directory</h2><p>Let people sign in with their work name and password from LDAP or Active Directory.</p>
        <Form action="Save" run={async (x) => { await put('directory', { on: !!x.on, url: x.url, startTls: !!x.startTls, bindDn: x.bindDn, bindPassword: x.bindPassword, base: x.base, loginAttr: x.loginAttr, emailAttr: x.emailAttr, nameAttr: x.nameAttr, join: !!x.join }); toast('Saved'); reload(); }}>
          <Check label="Use a company directory" name="on" checked={d.on} />
          <Field label="Directory address" name="url" defaultValue={d.url} placeholder="ldaps://directory.example.com" />
          <Check label="Switch to an encrypted connection after connecting (StartTLS)" name="startTls" checked={d.startTls} hint="Not needed when the address starts with ldaps://" />
          <div class="pair"><Field label="Account that can look people up" name="bindDn" defaultValue={d.bindDn} placeholder="cn=reader,dc=example,dc=com" autocomplete="off" /><Field label="Its password" name="bindPassword" type="password" placeholder={kept(d.bindPasswordSet)} autocomplete="new-password" /></div>
          <Field label="Where people are kept" name="base" defaultValue={d.base} placeholder="ou=people,dc=example,dc=com" />
          <div class="pair"><Field label="Work name field" name="loginAttr" defaultValue={d.loginAttr} hint="sAMAccountName for Active Directory" /><Field label="Email field" name="emailAttr" defaultValue={d.emailAttr} /><Field label="Full name field" name="nameAttr" defaultValue={d.nameAttr} /></div>
          <Check label="New people can join by themselves" name="join" checked={d.join} />
        </Form>
      </section>
    </>
  );
}

// ---------- plugins, look and Ask ----------
export function ExtraSettings() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  const file = useRef<HTMLInputElement>(null);
  if (!a) return null;
  return (
    <>
      <section><h2>Ask the wiki</h2><p>People ask a question and get an answer from pages they can open. It works with any service that speaks the OpenAI chat format, including one running on your own computers.</p>
        <Form action="Save" run={async (d) => { await put('ask', { url: d.url, model: d.model, key: d.key }); await loadMe(); toast('Saved'); reload(); }}>
          <Field label="Service address" name="url" type="url" defaultValue={a.ask.url} placeholder="http://localhost:11434/v1" hint="Leave empty to switch Ask off. The parts of pages that match a question are sent to this service." />
          <div class="pair"><Field label="Model" name="model" defaultValue={a.ask.model} /><Field label="Key" name="key" type="password" placeholder={kept(a.ask.keySet)} autocomplete="new-password" /></div>
        </Form></section>
      <section><h2>Plugins</h2><p>Plugins add new things to pages. They run with the access of whoever is reading, so only add ones you trust.</p>
        <div class="rows">{a.plugins.map((p: any) => <div class="row" key={p.id}><Icon i={Plug} /><span class="grow"><strong>{p.name}</strong><small>{p.about}{p.author ? ` ${p.author}, ${p.version}` : ''}</small></span>{!p.included && <button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/plugins/${p.id}`, { method: 'DELETE' })); reload(); }}>Remove</button>}<button type="button" onClick={async () => { await attempt(() => api(`/plugins/${p.id}`, { method: 'PATCH', body: { on: !p.on } }), p.on ? 'Switched off. Reload to see it.' : 'Switched on. Reload to see it.'); reload(); }}>{p.on ? 'Switch off' : 'Switch on'}</button></div>)}</div>
        <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={async (e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f && (await attempt(() => api('/plugins', { raw: f }), 'Added. Switch it on when you are ready.'))) reload(); }} />
        <button type="button" class="spaced" onClick={() => file.current?.click()}><Icon i={Upload} size={16} />Add a plugin</button></section>
      <section><h2>Your own look</h2><p>CSS added here applies to everyone, and to public links.</p><Form action="Save" run={async (d) => { await put('css', { css: d.css }); await loadMe(); toast('Saved'); }}><textarea name="css" rows={6} class="code-in" aria-label="CSS" spellcheck={false} defaultValue={a.css} placeholder=":root { --act: #1c4563; }" /></Form></section>
    </>
  );
}

// ---------- groups ----------
export function Groups() {
  const { data, reload } = useLoad(() => api<{ id: string; name: string; people: Person[] }[]>('/groups'), []);
  const { data: people } = useLoad(() => api<(Person & { disabled?: boolean })[]>('/people'), []);
  const set = async (g: string, p: string, on: boolean) => { await attempt(() => api(`/groups/${g}/people/${p}`, { method: 'PUT', body: { on } })); reload(); };
  return (
    <section><h2>Groups</h2><p>Add a group to a space once, instead of adding each person.</p>
      <Form action="Create group" run={async (d) => { await api('/groups', { body: { name: d.name } }); reload(); }}><Field label="Group name" name="name" required maxLength={60} placeholder="Finance" /></Form>
      {data?.map((g) => <div class="group" key={g.id}><h3><Icon i={Users} size={16} />{g.name}<button type="button" class="plain bad" onClick={() => confirmThen(`Delete the group “${g.name}”?`, 'People in it lose the access it gave them.', 'Delete group', async () => { await api(`/groups/${g.id}`, { method: 'DELETE' }); reload(); return true; })}>Delete</button></h3>
        <div class="chips">{g.people.map((p) => <span class="tag" key={p.id}><Avatar who={p} size={18} />{p.name}<button type="button" aria-label={`Remove ${p.name}`} onClick={() => void set(g.id, p.id, false)}>×</button></span>)}
          <select aria-label={`Add someone to ${g.name}`} value="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void set(g.id, v, true); }}><option value="">Add someone</option>{people?.filter((p) => !p.disabled && !g.people.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div></div>)}
    </section>
  );
}
