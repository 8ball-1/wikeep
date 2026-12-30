import { Lock, Users, X } from 'lucide';
import { useState } from 'preact/hooks';
import { type Page, type Person, api, bump, count, pagePath, t, toast, tx, useLoad } from './lib.ts';
import { link } from './shell.tsx';
import { Avatar, Dialog, Form, Icon, IconButton, close, open } from './ui.tsx';

interface Row { id: string; name: string; color?: string; size?: number; role: 'view' | 'edit' }
interface Now { closed: 0 | 1 | 2; inherited: { id: string; title: string; closed: number } | null; people: Row[]; groups: Row[] }

export const closedLabel = (closed: number) => (closed === 2 ? t('Only some people can open this page') : t('Only some people can edit this page'));

/** Who may open or edit one page and the pages inside it. */
export function openLimits(page: Page) {
  const Limits = () => {
    const { data, error } = useLoad(() => api<Now>(`/pages/${page.id}/limits`), []);
    return <Dialog title={t('Who can open this page')}>{error && <p class="error">{error.message}</p>}{data && (page.canEdit ? <Change page={page} now={data} /> : <Look now={data} />)}</Dialog>;
  };
  open(<Limits />);
}

function From({ now }: { now: Now }) {
  if (!now.inherited) return null;
  const { id, title, closed } = now.inherited;
  const at = <a {...link(pagePath({ id, title }))}>{title}</a>;
  return <p>{closed === 2 ? tx('This page is inside {0}, which only some people can open.', at) : tx('This page is inside {0}, which only some people can edit.', at)}</p>;
}
const Someone = ({ r, group, children }: { r: Row; group?: boolean; children?: any }) => <div class="row">{group ? <Icon i={Users} /> : <Avatar who={r as Person} size={28} />}<span class="grow"><strong>{r.name}</strong>{group && <small>{count(r.size ?? 0, 'Group of {0} person', 'Group of {0} people')}</small>}</span>{children}</div>;

function Look({ now }: { now: Now }) {
  return (
    <>
      <From now={now} />
      {!now.inherited && <p>{closedLabel(now.closed)}.</p>}
      <div class="rows">{now.groups.map((g) => <Someone key={g.id} r={g} group><small>{g.role === 'edit' ? t('Can edit') : t('Can read')}</small></Someone>)}{now.people.map((p) => <Someone key={p.id} r={p}><small>{p.role === 'edit' ? t('Can edit') : t('Can read')}</small></Someone>)}</div>
      <p class="quiet">{t('People who manage the space can always open it.')}</p>
    </>
  );
}

function Change({ page, now }: { page: Page; now: Now }) {
  const [closed, setClosed] = useState(now.closed);
  const [people, setPeople] = useState<Row[]>(now.inherited ? [] : now.people);
  const [groups, setGroups] = useState<Row[]>(now.inherited ? [] : now.groups);
  const { data: everyone } = useLoad(() => api<Person[]>(`/spaces/${page.space.id}/people`), []);
  const { data: allGroups } = useLoad(() => api<{ id: string; name: string; people: Person[] }[]>('/groups'), []);
  const ways: [0 | 1 | 2, string, string][] = [
    [0, t('Everyone who can open {0}', page.space.name), t('Follows the settings of the space.')],
    [1, t('Everyone can read it, only some can edit it'), ''],
    [2, t('Only some people can open it'), t('Nobody else sees that it exists, not even in search.')],
  ];
  const list = (rows: Row[], set: (r: Row[]) => void, group: boolean) => rows.map((r) => (
    <Someone key={r.id} r={r} group={group}>
      {closed === 2 && <select aria-label={t('What {0} can do', r.name)} value={r.role} onChange={(e) => { const role = e.currentTarget.value as Row['role']; set(rows.map((x) => (x.id === r.id ? { ...x, role } : x))); }}><option value="view" selected={r.role === 'view'}>{t('Can read')}</option><option value="edit" selected={r.role === 'edit'}>{t('Can edit')}</option></select>}
      <IconButton i={X} label={t('Remove {0}', r.name)} onClick={() => set(rows.filter((x) => x.id !== r.id))} />
    </Someone>
  ));
  const add = (label: string, from: Row[], have: Row[], set: (r: Row[]) => void) => {
    const left = from.filter((p) => !have.some((x) => x.id === p.id));
    return left.length > 0 && <label class="field"><span>{label}</span><select value="" onChange={(e) => { const r = left.find((x) => x.id === e.currentTarget.value); e.currentTarget.value = ''; if (r) set([...have, { ...r, role: 'edit' }]); }}><option value="">{t('Choose')}</option>{left.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
  };
  return (
    <Form action={t('Save')} cancel run={async () => {
      const r = await api<{ links: number }>(`/pages/${page.id}/limits`, { method: 'PUT', body: { closed, people: people.map(({ id, role }) => ({ id, role })), groups: groups.map(({ id, role }) => ({ id, role })) } });
      close();
      toast(r.links ? count(r.links, 'Saved. {0} public link to it was turned off.', 'Saved. {0} public links to it were turned off.') : t('Saved'));
      bump(`page:${page.id}`);
    }}>
      <From now={now} />
      <div role="radiogroup" aria-label={t('Who can open this page')}>
        {ways.map(([v, label, hint]) => <label class="check" key={v}><input type="radio" name="closed" checked={closed === v} onChange={() => setClosed(v)} /><span>{label}{hint && <small>{hint}</small>}</span></label>)}
      </div>
      {closed > 0 && <>
        <div class="rows">{list(groups, setGroups, true)}{list(people, setPeople, false)}</div>
        <div class="pair">{add(t('Add someone'), (everyone ?? []).map((p) => ({ ...p, role: 'edit' as const })), people, setPeople)}{add(t('Add a group'), (allGroups ?? []).map((g) => ({ id: g.id, name: g.name, size: g.people.length, role: 'edit' as const })), groups, setGroups)}</div>
        <p class="quiet">{t('This counts for the pages inside it too. You, and people who manage the space, can always open it.')}</p>
      </>}
    </Form>
  );
}
export const LockMark = ({ closed }: { closed: number }) => (closed ? <span class="lock-mark" title={closedLabel(closed)}><Icon i={Lock} size={12} /></span> : null);
