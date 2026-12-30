import { useEffect, useState } from 'preact/hooks';

export interface Person { id: string; name: string; color: string }
export interface Space { id: string; name: string; icon: string; about: string; private: boolean; teamRole: 'view' | 'edit'; level: 1 | 2 | 3 }
export interface Node { id: string; parent: string | null; title: string; icon: string; fresh: 'none' | 'ok' | 'soon' | 'due'; template: boolean }
export interface Me {
  team: string; setup?: boolean; signedOut?: boolean; version: string; base: string; maxUpload: number;
  user: { id: string; name: string; email: string; role: 'owner' | 'admin' | 'member' | 'guest'; color: string }; spaces: Space[]; unread: number;
}
export interface Page {
  id: string; title: string; icon: string; body: string; space: { id: string; name: string; icon: string }; parent: string | null;
  above: { id: string; title: string; icon: string }[]; template: boolean; canEdit: boolean; canManage: boolean; trashedAt: number | null;
  createdAt: number; createdBy: Person | null; updatedAt: number; updatedBy: Person | null; updatedVia: string;
  owner: Person | null; reviewDays: number | null; checkedAt: number | null; fresh: { state: Node['fresh']; dueAt: number | null };
  stamps: { at: number; who: Person | null }[]; tags: string[]; starred: boolean; linkedFrom: { id: string; title: string; icon: string }[];
  links: Record<string, string | null>; editing: Person[]; openComments: number; openSuggestions: number;
}

export class ApiError extends Error { constructor(readonly status: number, message: string) { super(message); } }

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; raw?: Blob } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body !== undefined || opts.raw ? 'POST' : 'GET'),
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
  } catch { throw new ApiError(0, 'Cannot reach the server. Check your connection, then try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.me && !state.me.signedOut && !path.startsWith('/shared')) void loadMe();
    throw new ApiError(res.status, data.error ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

// ---------- shared state ----------
interface State {
  me: Me | null; path: string; trees: Record<string, Node[]>; toast: { id: number; text: string; bad?: boolean; undo?: () => void } | null;
  dialog: any; menu: boolean; version: Record<string, number>; online: boolean;
}
export let state: State = { me: null, path: location.pathname + location.search, trees: {}, toast: null, dialog: null, menu: false, version: {}, online: true };
const watchers = new Set<() => void>();
export function set(change: Partial<State>) { state = { ...state, ...change }; for (const w of [...watchers]) w(); }
export function use<T>(pick: (s: State) => T): T {
  const [value, setValue] = useState(() => pick(state));
  useEffect(() => {
    const check = () => setValue(() => pick(state));
    check();
    watchers.add(check);
    return () => { watchers.delete(check); };
  }, []);
  return value;
}

/** Loads data and loads it again when `keys` change. Late answers to old questions are dropped. */
export function useLoad<T>(load: () => Promise<T>, keys: unknown[]): { data: T | null; error: ApiError | null; reload: () => void } {
  const [s, setS] = useState<{ data: T | null; error: ApiError | null }>({ data: null, error: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    load().then((data) => live && setS({ data, error: null }), (error) => live && setS((o) => ({ data: error.status ? null : o.data, error })));
    return () => { live = false; };
  }, [...keys, n]);
  return { ...s, reload: () => setN((x) => x + 1) };
}

export function go(path: string, replace = false) {
  if (path !== state.path) { if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path); }
  set({ path, menu: false });
}
addEventListener('popstate', () => set({ path: location.pathname + location.search, dialog: null }));

export async function loadMe() { const me = await api<Me>('/me'); set({ me }); return me; }
export async function loadTree(space: string) {
  try { const t = await api<Node[]>(`/spaces/${space}/tree`); set({ trees: { ...state.trees, [space]: t } }); } catch { /* the space went away; the list of spaces reloads too */ }
}
let toastId = 0;
export function toast(text: string, opts: { bad?: boolean; undo?: () => void } = {}) {
  const id = ++toastId;
  set({ toast: { id, text, ...opts } });
  setTimeout(() => { if (state.toast?.id === id) set({ toast: null }); }, opts.undo ? 8000 : opts.bad ? 6000 : 3000);
}
/** Runs something that may fail and says so in plain words. */
export async function attempt<T>(run: () => Promise<T>, done?: string): Promise<T | undefined> {
  try { const r = await run(); if (done) toast(done); return r; } catch (e) { toast((e as Error).message, { bad: true }); return undefined; }
}
export const bump = (key: string) => set({ version: { ...state.version, [key]: (state.version[key] ?? 0) + 1 } });

let stream: EventSource | null = null;
export function listen() {
  stream?.close();
  stream = new EventSource('/api/stream');
  let opened = false;
  stream.onopen = () => {
    set({ online: true });
    if (opened) { void loadMe(); for (const s of Object.keys(state.trees)) void loadTree(s); for (const k of Object.keys(state.version)) bump(k); }
    opened = true;
  };
  stream.onerror = () => { set({ online: false }); if (stream?.readyState === 2) setTimeout(listen, 5000); };
  const trees = new Map<string, ReturnType<typeof setTimeout>>();
  stream.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'tree') { clearTimeout(trees.get(e.space)); trees.set(e.space, setTimeout(() => { if (state.trees[e.space]) void loadTree(e.space); bump('home'); }, 120)); }
    else if (e.type === 'page') { bump(`page:${e.page}`); bump('home'); }
    else if (e.type === 'presence') bump(`presence:${e.page}`);
    else if (e.type === 'comments') { bump(`comments:${e.page}`); bump(`page:${e.page}`); }
    else if (e.type === 'suggestions') bump('home');
    else if (e.type === 'spaces' || e.type === 'notices') void loadMe();
  };
}

// ---------- words ----------
const rel = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function ago(at: number): string {
  const s = (at - Date.now()) / 1000;
  const a = Math.abs(s);
  if (a < 45) return 'just now';
  if (a < 3600) return rel.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rel.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 14) return rel.format(Math.round(s / 86400), 'day');
  return day(at);
}
export const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
export const stampDay = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
export const exact = (at: number) => new Date(at).toLocaleString();
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const KEY = isMac ? '⌘' : 'Ctrl';
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const pagePath = (p: { id: string; title: string }) => { const s = p.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60); return `/p/${p.id}${s ? `/${s}` : ''}`; };

/** Keeps small conveniences between visits. Works without storage too. */
export const keep = {
  get<T>(key: string, fallback: T): T { try { const v = localStorage.getItem(`qh:${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key: string, value: unknown) { try { localStorage.setItem(`qh:${key}`, JSON.stringify(value)); } catch { /* private window */ } },
};
