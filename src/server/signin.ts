import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { Client as Ldap, EqualityFilter, Filter } from 'ldapts';
import { Fail, type People, type User, log, sha } from './core.ts';
import type { Db } from './db.ts';

// ---------- single sign-on ----------

export interface Provider {
  id: string; name: string; kind: 'oidc' | 'github'; issuer: string; clientId: string; clientSecret: string;
  /** New people may join by themselves. If off, they need an account first. */
  join: boolean;
  /** Only these email domains, if any are listed. */
  domains: string[];
  /** The provider only holds addresses your company controls, so an address proves who someone is. */
  trustEmail: boolean;
  /** The claim that lists someone's groups, if those should be copied here. */
  groups?: string;
}
export interface Outside { provider: string; subject: string; email: string; emailProven: boolean; name: string; groups?: string[] }

const get = async (url: string, headers: Record<string, string> = {}) => {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'wikeep', ...headers }, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json() as Promise<any>;
};
const b64 = (s: string) => Buffer.from(s, 'base64url');

export class SignOn {
  private cache = new Map<string, { at: number; value: any }>();
  constructor(private db: Db) {}

  list(): Provider[] { return this.db.json<{ list: Provider[] }>('sso', { list: [] }).list; }
  find(id: string): Provider { const p = this.list().find((x) => x.id === id); if (!p) throw new Fail(404, 'That way to sign in is not set up.'); return p; }

  private async cached(url: string, fresh = false) {
    const hit = this.cache.get(url);
    if (hit && !fresh && Date.now() - hit.at < 3_600_000) return hit.value;
    const value = await get(url);
    this.cache.set(url, { at: Date.now(), value });
    return value;
  }
  async discover(issuer: string) {
    const d = await this.cached(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    if (typeof d.issuer !== 'string' || typeof d.authorization_endpoint !== 'string' || typeof d.token_endpoint !== 'string' || typeof d.jwks_uri !== 'string') throw new Error('That address is not a sign-in provider.');
    return d;
  }

  /** Where to send the browser, and what to remember until it comes back. */
  async begin(p: Provider, redirect: string): Promise<{ url: string; memo: string }> {
    const memo = { p: p.id, state: randomBytes(18).toString('base64url'), nonce: randomBytes(18).toString('base64url'), verifier: randomBytes(32).toString('base64url') };
    const endpoint = p.kind === 'github' ? 'https://github.com/login/oauth/authorize' : (await this.discover(p.issuer)).authorization_endpoint;
    const url = new URL(endpoint);
    const q = { response_type: 'code', client_id: p.clientId, redirect_uri: redirect, scope: p.kind === 'github' ? 'read:user user:email' : 'openid email profile', state: memo.state, code_challenge: createHash('sha256').update(memo.verifier).digest('base64url'), code_challenge_method: 'S256', ...(p.kind === 'oidc' ? { nonce: memo.nonce } : {}) };
    for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
    return { url: url.href, memo: Buffer.from(JSON.stringify(memo)).toString('base64url') };
  }

  async finish(p: Provider, redirect: string, query: URLSearchParams, memoText: string): Promise<Outside> {
    let memo: any;
    try { memo = JSON.parse(b64(memoText).toString()); } catch { throw new Fail(400, 'That sign-in took too long. Try again.'); }
    const state = query.get('state') ?? '';
    if (memo.p !== p.id || !same(state, String(memo.state))) throw new Fail(400, 'That sign-in took too long. Try again.');
    if (query.get('error')) throw new Fail(403, `${p.name} did not sign you in.`);
    const code = query.get('code');
    if (!code) throw new Fail(400, `${p.name} did not sign you in.`);
    const tokenUrl = p.kind === 'github' ? 'https://github.com/login/oauth/access_token' : (await this.discover(p.issuer)).token_endpoint;
    const r = await fetch(tokenUrl, {
      method: 'POST', signal: AbortSignal.timeout(10_000), redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: p.clientId, client_secret: p.clientSecret, code_verifier: memo.verifier }),
    });
    const t = await r.json().catch(() => ({})) as any;
    if (!r.ok || t.error) throw new Error(`${p.name} refused the code: ${t.error_description ?? t.error ?? r.status}`);
    if (p.kind === 'github') {
      const auth = { authorization: `Bearer ${t.access_token}` };
      const [me, emails] = await Promise.all([get('https://api.github.com/user', auth), get('https://api.github.com/user/emails', auth)]);
      const main = emails.find((e: any) => e.primary && e.verified);
      if (!main) throw new Fail(403, 'Your GitHub account has no verified email address.');
      return { provider: p.id, subject: String(me.id), email: main.email, emailProven: true, name: me.name || me.login };
    }
    const c = await this.checkToken(p, String(t.id_token ?? ''), memo.nonce);
    const email = c.email ?? (/^[^\s@]+@[^\s@]+$/.test(c.preferred_username ?? '') ? c.preferred_username : '');
    if (!email) throw new Fail(403, `${p.name} did not share your email address.`);
    return { provider: p.id, subject: String(c.sub), email, emailProven: p.trustEmail || c.email_verified === true || c.email_verified === 'true', name: c.name || email.split('@')[0], ...(p.groups ? { groups: (Array.isArray(c[p.groups]) ? c[p.groups] : c[p.groups] ? [c[p.groups]] : []).filter((g: unknown) => typeof g === 'string') } : {}) };
  }

  /** Checks the signature and every claim that ties this token to us, to this provider and to this one sign-in. */
  private async checkToken(p: Provider, token: string, nonce: string) {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) throw new Error('The provider sent no identity.');
    const head = JSON.parse(b64(h).toString());
    const d = await this.discover(p.issuer);
    const hashes: Record<string, string> = { RS256: 'RSA-SHA256', RS384: 'RSA-SHA384', RS512: 'RSA-SHA512', ES256: 'sha256' };
    if (!hashes[head.alg]) throw new Error(`The provider signs with ${String(head.alg).slice(0, 20)}, which is not supported.`);
    const pick = (set: any) => set.keys.find((k: any) => (!head.kid || k.kid === head.kid) && k.kty === (head.alg === 'ES256' ? 'EC' : 'RSA') && k.use !== 'enc');
    const jwk = pick(await this.cached(d.jwks_uri)) ?? pick(await this.cached(d.jwks_uri, true));
    if (!jwk) throw new Error('The provider signed with an unknown key.');
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    if (!verify(hashes[head.alg], Buffer.from(`${h}.${b}`), head.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, b64(s))) throw new Error('The identity was not signed by the provider.');
    const c = JSON.parse(b64(b).toString());
    const now = Date.now() / 1000;
    // Microsoft's shared address names no single company, so the real one is filled in from the token.
    const issuer = String(d.issuer).replace('{tenantid}', String(c.tid ?? ''));
    const audience = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== issuer || !audience.includes(p.clientId) || (audience.length > 1 && c.azp !== p.clientId)) throw new Error('The identity was meant for someone else.');
    if (!(c.exp > now - 60) || (c.nbf && c.nbf > now + 60)) throw new Error('The identity has expired.');
    if (!same(String(c.nonce ?? ''), nonce)) throw new Error('The identity belongs to another sign-in.');
    if (!c.sub) throw new Error('The identity names nobody.');
    return c;
  }
}
const same = (a: string, b: string) => a.length > 0 && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Finds or creates the person behind an outside account. `signedIn` links it to someone who is already here. */
export function welcome(db: Db, people: People, who: Outside, rules: { join: boolean; domains: string[]; name: string }, signedIn: User | null, ip: string): User {
  const known = db.get<{ user_id: string }>('SELECT user_id FROM identities WHERE provider = ? AND subject = ?', who.provider, who.subject);
  const link = (id: string) => db.run('INSERT INTO identities VALUES (?, ?, ?, ?)', who.provider, who.subject, id, Date.now());
  if (known) {
    if (signedIn && signedIn.id !== known.user_id) throw new Fail(409, 'That account already belongs to someone else here.');
    const u = people.byId(known.user_id)!;
    if (u.disabled) throw new Fail(403, 'You no longer have access to this wiki.');
    return u;
  }
  if (signedIn) { link(signedIn.id); log(db, { user: signedIn }, 'signin.linked', rules.name, ip); return signedIn; }
  if (rules.domains.length && !(who.emailProven && rules.domains.some((d) => who.email.toLowerCase().endsWith(`@${d.toLowerCase()}`)))) throw new Fail(403, 'Your email address is not on the list for this wiki.');
  const row = db.get<{ id: string; disabled: number }>('SELECT id, disabled FROM users WHERE email = ?', who.email);
  if (row) {
    if (row.disabled) throw new Fail(403, 'You no longer have access to this wiki.');
    // Without proof that the address is theirs, anyone could claim someone else's account.
    if (!who.emailProven) throw new Fail(403, `You already have an account here. Sign in with your password, then connect ${rules.name} in Settings.`);
    link(row.id);
    log(db, { user: row }, 'signin.linked', rules.name, ip);
    return people.byId(row.id)!;
  }
  if (!rules.join) throw new Fail(403, 'You do not have an account here yet. Ask for an invite.');
  if (!who.emailProven) throw new Fail(403, `${rules.name} has not confirmed your email address.`);
  return db.tx(() => {
    const u = people.add(who.email, who.name.replace(/\s+/g, ' ').trim().slice(0, 60) || who.email, 'none', 'member');
    db.run('UPDATE users SET outside = 1 WHERE id = ?', u.id);
    link(u.id);
    log(db, { user: u }, 'person.joined', `${u.email} (${rules.name})`, ip);
    return u;
  });
}

// ---------- company directory (LDAP and Active Directory) ----------

export interface Directory { on: boolean; url: string; bindDn: string; bindPassword: string; base: string; loginAttr: string; emailAttr: string; nameAttr: string; groupAttr: string; startTls: boolean; join: boolean }
export const NO_DIRECTORY: Directory = { on: false, url: '', bindDn: '', bindPassword: '', base: '', loginAttr: 'uid', emailAttr: 'mail', nameAttr: 'cn', groupAttr: '', startTls: false, join: true };

/** Active Directory names a group by its whole place in the tree: CN=Finance,OU=Groups,DC=example,DC=com. */
const groupName = (dn: string) => (/^cn=((?:\\.|[^,\\])+)/i.exec(dn)?.[1] ?? dn).replace(/\\([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1');

/** Looks someone up, then signs in to the directory as them. Null means the name or password is wrong. */
export async function askDirectory(d: Directory, login: string, password: string): Promise<Outside | null> {
  // Directories accept an empty password as "no one in particular" and call it a success.
  if (!login || !password) return null;
  const client = new Ldap({ url: d.url, timeout: 8000, connectTimeout: 8000 });
  const first = (v: unknown) => String(Array.isArray(v) ? v[0] ?? '' : v ?? '');
  try {
    if (d.startTls) await client.startTLS({});
    if (d.bindDn) await client.bind(d.bindDn, d.bindPassword);
    const attr = login.includes('@') ? d.emailAttr : d.loginAttr;
    const { searchEntries } = await client.search(d.base, { scope: 'sub', filter: new EqualityFilter({ attribute: attr, value: login }) as Filter, attributes: [d.emailAttr, d.nameAttr, ...(d.groupAttr ? [d.groupAttr] : [])], sizeLimit: 2 });
    if (searchEntries.length !== 1) return null;
    const e = searchEntries[0]!;
    try { await client.bind(e.dn, password); } catch (x) { if (/InvalidCredentials|0x31|49/.test(`${(x as Error).name} ${(x as any).code}`)) return null; throw x; }
    const email = first(e[d.emailAttr]);
    if (!email) throw new Fail(403, 'Your entry in the company directory has no email address.');
    return { provider: 'directory', subject: e.dn.toLowerCase(), email, emailProven: true, name: first(e[d.nameAttr]) || email, ...(d.groupAttr ? { groups: [e[d.groupAttr] ?? []].flat().map((g) => groupName(String(g))) } : {}) };
  } finally { await client.unbind().catch(() => {}); }
}

// ---------- two-step codes ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string { let bits = ''; for (const b of randomBytes(20)) bits += b.toString(2).padStart(8, '0'); return bits.match(/.{5}/g)!.map((x) => B32[parseInt(x, 2)]).join(''); }
export function totpCode(secret32: string, step: number): string {
  const bits = [...secret32].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Checks a code from an authenticator app, or a recovery code. Each one works once. */
export function checkSecondStep(db: Db, userId: string, secret32: string, given: string): boolean {
  const code = given.replace(/[\s-]/g, '').toLowerCase();
  if (/^\d{6}$/.test(code)) {
    const now = Math.floor(Date.now() / 30_000);
    const last = db.get<{ totp_step: number }>('SELECT totp_step FROM users WHERE id = ?', userId)!.totp_step;
    for (const step of [now, now - 1, now + 1]) if (step > last && same(totpCode(secret32, step), code)) { db.run('UPDATE users SET totp_step = ? WHERE id = ?', step, userId); return true; }
    return false;
  }
  return db.run('DELETE FROM recovery_codes WHERE user_id = ? AND hash = ?', userId, sha(code)).changes === 1;
}
export function newRecoveryCodes(db: Db, userId: string): string[] {
  const codes = Array.from({ length: 8 }, () => randomBytes(5).toString('hex'));
  db.run('DELETE FROM recovery_codes WHERE user_id = ?', userId);
  for (const c of codes) db.run('INSERT INTO recovery_codes VALUES (?, ?)', userId, sha(c));
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}
