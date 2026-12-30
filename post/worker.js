/* What stands at the address: the planner itself (the files in planner/) and its post office. My devices leave their pages here and fetch what the others have left.
   Everything arrives locked. The key never comes here: this place knows numbers, sizes and times, and nothing of what is written.
   One planner lives here. The first device takes it into its care, and from then on nobody gets in without being let in by one of my devices. */
import {DurableObject} from 'cloudflare:workers';

const PART = 2e6, DOCS = 24e6;
const say = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}}), no = (why, status) => say({no: why}, status);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''), hashOf = async t => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))), b64 = b => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); }, unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const enc = new TextEncoder(), url64 = b => b64(b instanceof Uint8Array ? b.slice().buffer : b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), unurl = s => unb64(s.replace(/-/g, '+').replace(/_/g, '/'));
const NAME = /^[0-9a-f]{32}$/, shelfOf = id => 's' + parseInt(id.slice(0, 2), 16) % 5; // the files stand on five shelves, because one shelf holds only a fifth of what is free

export default {
  async fetch(req, env) {
    const p = new URL(req.url).pathname.split('/').filter(Boolean); if (p[0] !== 'v1') return p.length || !env.ASSETS ? new Response('There is nothing here.', {status: 404, headers: {'content-type': 'text/plain'}}) : env.ASSETS.fetch(new Request(new URL('/index.html', req.url), {headers: req.headers})); // the files are handed out without me, only the bare address asks here
    const desk = env.DESK.get(env.DESK.idFromName('one')), live = p[1] === 'live', word = live ? (req.headers.get('sec-websocket-protocol') || '').split(',').map(s => s.trim()).find(s => s.startsWith('a.'))?.slice(2) : (req.headers.get('authorization') || '').replace(/^Bearer /, '');
    try {
      if (p[1] === 'pair') return await pair(req, desk, p[2], word); if (p[1] === 'join' && req.method === 'POST') return say(...await desk.join(await req.json()));
      const dev = word && word.length > 30 ? await desk.who(await hashOf(word)) : -1; if (dev < 0) return no({'-2': 'empty', '-3': 'left'}[dev] || 'unknown', 401);
      const on = (to, path) => { const h = new Headers(req.headers); h.set('x-dev', String(dev)); h.delete('authorization'); return to.fetch(new Request('https://desk/' + path, {method: req.method, headers: h, body: req.body})); }; // large things pass through here unread: this door may only think for a hundredth of a second at a time, the rooms behind it for thirty seconds
      if (live) return on(desk, 'live');
      if (p[1] === 'since' && req.method === 'GET') return on(desk, 'since/' + (+p[2] || 0));
      if (p[1] === 'docs' && req.method === 'POST') return on(desk, 'docs');
      if (p[1] === 'file' && NAME.test(p[2] || '')) {
        const shelf = env.SHELF.get(env.SHELF.idFromName(shelfOf(p[2])));
        if (p[3] !== undefined) { const i = +p[3]; if (!(i >= 0 && i < 4000)) return no('what', 400); return req.method === 'PUT' || req.method === 'GET' ? on(shelf, `${p[2]}/${i}`) : no('what', 400); }
        if (req.method === 'PUT') { const o = await req.json(); return say(await desk.file(p[2], {n: +o.n, size: +o.size, e: String(o.e).slice(0, 4000), base: +o.base || 0}, dev)); }
        if (req.method === 'DELETE') { await shelf.drop(p[2]); return say(await desk.gone(p[2], dev)); }
      }
      if (p[1] === 'bell') { // reminders: each device says where it can be reached, and any of them leaves the list of what is coming
        if (req.method === 'GET') return say(await desk.bell(dev)); const o = await req.json(); if (p[2] === 'list') return say(await desk.bells(o.l)); if (p[2] === 'try') return say(await desk.tryOut(dev, String(o.b).slice(0, 3000))); return say(await desk.reach(dev, o.sub, new URL(req.url).origin));
      }
      if (p[1] === 'device') { if (req.method === 'DELETE') return say(await desk.leave(+p[2], dev)); return say(await desk.name(String((await req.json()).e).slice(0, 2000), dev)); }
      return no('what', 404);
    } catch (e) { return lost(e); }
  }
};
const lost = e => /full|SQLITE_FULL|limit/i.test(String(e?.message)) ? no('full', 507) : no('stuck', 500);
async function pair(req, desk, slot, word) { // a new device is let in: one of mine leaves the key here for ten minutes, locked with a code that only stands on its screen
  if (!NAME.test(slot || '')) return no('what', 400);
  if (req.method === 'PUT') { if (!word || await desk.who(await hashOf(word)) < 0) return no('unknown', 401); const t = await req.text(); if (t.length > 4000) return no('too large', 413); await desk.leaveKey(slot, t); return say({ok: 1}); }
  const r = await desk.takeKey(slot); return r === 'busy' ? no('busy', 429) : r ? say({b: r}) : no('missing', 404);
}

export class Desk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.db = ctx.storage.sql; ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('p', 'q'));
    this.db.exec(`CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS docs(k TEXT PRIMARY KEY, seq INTEGER, dev INTEGER, t INTEGER, b BLOB); CREATE INDEX IF NOT EXISTS docs_seq ON docs(seq);
      CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, seq INTEGER, dev INTEGER, n INTEGER, size INTEGER, e TEXT, gone INTEGER DEFAULT 0); CREATE INDEX IF NOT EXISTS files_seq ON files(seq);
      CREATE TABLE IF NOT EXISTS devices(no INTEGER, hash TEXT PRIMARY KEY, e TEXT, since INTEGER, seen INTEGER, seq INTEGER, off INTEGER DEFAULT 0); CREATE TABLE IF NOT EXISTS pairs(slot TEXT PRIMARY KEY, b TEXT, till INTEGER); CREATE TABLE IF NOT EXISTS subs(no INTEGER PRIMARY KEY, sub TEXT, last TEXT);`);
  }
  one(q, ...a) { return this.db.exec(q, ...a).toArray()[0]; } all(q, ...a) { return this.db.exec(q, ...a).toArray(); }
  meta(k, v) { if (v === undefined) return this.one('SELECT v FROM meta WHERE k=?', k)?.v; this.db.exec('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v); return v; }
  next() { return this.meta('seq', (this.meta('seq') || 0) + 1); }
  ring(dev) { const seq = this.meta('seq') || 0; for (const w of this.ctx.getWebSockets()) if (w.deserializeAttachment()?.dev !== dev) try { w.send(JSON.stringify({seq})); } catch {} } // the others hear that something is here
  who(hash) { if (!this.meta('care')) return -2; const d = this.one('SELECT no, seen, off FROM devices WHERE hash=?', hash); if (!d) return -1; if (d.off) return -3; if (Date.now() - d.seen > 6e4) this.db.exec('UPDATE devices SET seen=? WHERE hash=?', Date.now(), hash); return d.no; }
  join({care, hash, e, want}) { // care proves that this device has the key. The very first one decides what the proof is
    if (!/^[0-9a-f]{64}$/.test(care || '') || !/^[0-9a-f]{64}$/.test(hash || '')) return [{no: 'what'}, 400]; const had = this.meta('care'); if (had && had !== care) return [{no: 'taken'}, 403]; if (!had) this.meta('care', care);
    const old = this.one('SELECT no, off FROM devices WHERE hash=?', hash); if (old) return old.off ? [{no: 'left'}, 403] : [{dev: old.no, seq: this.meta('seq') || 0}]; const used = new Set(this.all('SELECT no FROM devices WHERE off=0').map(d => d.no)); let no = Number.isInteger(want) && want >= 0 && want < 16 && !used.has(want) ? want : 0; while (used.has(no)) no++; if (no > 15) return [{no: 'many'}, 409];
    this.db.exec('DELETE FROM devices WHERE no=? AND off=1 AND since<?', no, Date.now() - 31536e6); this.db.exec('INSERT INTO devices(no,hash,e,since,seen,seq) VALUES(?,?,?,?,?,0)', no, hash, String(e || '').slice(0, 2000), Date.now(), Date.now()); this.ring(no); return [{dev: no, seq: this.meta('seq') || 0}];
  }
  since(seq, dev) {
    const docs = []; let size = 0, upto = this.meta('seq') || 0; for (const d of this.db.exec('SELECT k, seq, dev, t, b FROM docs WHERE seq>? ORDER BY seq', seq)) { if (size > 12e6) { upto = docs.at(-1).seq; break; } docs.push({k: d.k, seq: d.seq, dev: d.dev, t: d.t, b: d.b ? b64(d.b) : null}); size += d.b?.byteLength || 0; }
    this.db.exec('UPDATE devices SET seq=? WHERE no=? AND off=0', seq, dev);
    return {seq: upto, more: upto < (this.meta('seq') || 0), docs, files: this.all('SELECT id, seq, dev, n, size, e, gone FROM files WHERE seq>? AND seq<=? ORDER BY seq', seq, upto), devices: this.all('SELECT no, e, since, seen FROM devices WHERE off=0 ORDER BY no'), size: this.one('SELECT SUM(size) AS s FROM files WHERE gone=0')?.s || 0};
  }
  take(list, dev) { // a page is only taken if its device knew the newest one. Otherwise it gets the newest one back and brings the two together itself
    const out = this.ctx.storage.transactionSync(() => list.map(d => { const now = this.one('SELECT seq, dev, t, b FROM docs WHERE k=?', d.k); if ((now?.seq || 0) !== (+d.base || 0)) return {k: d.k, now: now ? {seq: now.seq, dev: now.dev, t: now.t, b: now.b ? b64(now.b) : null} : {seq: 0, b: null}}; const seq = this.next(); this.db.exec('INSERT INTO docs(k,seq,dev,t,b) VALUES(?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET seq=excluded.seq, dev=excluded.dev, t=excluded.t, b=excluded.b', d.k, seq, dev, +d.t || 0, d.b === null ? null : unb64(d.b)); return {k: d.k, seq}; }));
    if (out.some(o => o.seq)) this.ring(dev); return {got: out};
  }
  file(id, {n, size, e, base}, dev) { const now = this.one('SELECT seq, gone FROM files WHERE id=?', id); if (now && !now.gone && now.seq !== base) return {now: now.seq}; const seq = this.next(); this.db.exec('INSERT INTO files(id,seq,dev,n,size,e,gone) VALUES(?,?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET seq=excluded.seq, dev=excluded.dev, n=excluded.n, size=excluded.size, e=excluded.e, gone=0', id, seq, dev, n, size, e); this.ring(dev); return {seq}; }
  gone(id, dev) { const seq = this.next(); this.db.exec("UPDATE files SET gone=1, seq=?, dev=?, size=0, e='' WHERE id=?", seq, dev, id); this.ring(dev); return {seq}; }
  name(e, dev) { this.db.exec('UPDATE devices SET e=? WHERE no=? AND off=0', e, dev); this.ring(dev); return {ok: 1}; }
  leave(no, dev) { this.db.exec('UPDATE devices SET off=1 WHERE no=?', no); this.db.exec('DELETE FROM subs WHERE no=?', no); for (const w of this.ctx.getWebSockets()) if (w.deserializeAttachment()?.dev === no) try { w.close(4001, 'left'); } catch {} this.ring(dev); return {ok: 1}; }

  /* reminders. The list is a row of times, each with a locked note. At its time a note goes to every device that wants to be told, through the push service of its maker (Google, Apple). They carry it without being able to read it, and neither can this place */
  async pushKey() { let k = this.meta('push'); if (k) return JSON.parse(k); const q = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']); k = {pub: url64(await crypto.subtle.exportKey('raw', q.publicKey)), own: await crypto.subtle.exportKey('jwk', q.privateKey)}; const had = this.meta('push'); if (had) return JSON.parse(had); this.meta('push', JSON.stringify(k)); return k; }
  async bell(dev) { const s = this.one('SELECT sub, last FROM subs WHERE no=?', dev); return {key: (await this.pushKey()).pub, at: s ? JSON.parse(s.sub).endpoint : null, last: s?.last || '', n: JSON.parse(this.meta('bells') || '[]').length, next: await this.ctx.storage.getAlarm()}; }
  reach(dev, sub, home) { if (home) this.meta('home', home); if (!sub) { this.db.exec('DELETE FROM subs WHERE no=?', dev); return {ok: 1}; } if (!/^https:\/\/|^http:\/\/127\.0\.0\.1/.test(sub.endpoint || '') || !sub.p256dh || !sub.auth) return {no: 'what'}; this.db.exec('DELETE FROM subs WHERE json_extract(sub, ?)=?', '$.endpoint', sub.endpoint); this.db.exec('INSERT OR REPLACE INTO subs(no,sub,last) VALUES(?,?,?)', dev, JSON.stringify({endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth}), ''); return {ok: 1}; }
  async bells(l) { if (!Array.isArray(l) || l.length > 2000) return {no: 'what'}; const s = JSON.stringify(l.map(({at, b, x}) => ({at: +at, b: String(b).slice(0, 3000), x: +x || 1800})).filter(q => q.at > 0).sort((a, b) => a.at - b.at)); if (s.length > 1.9e6) return {no: 'too large'}; this.meta('bells', s); await this.wind(); return {ok: 1}; }
  async wind() { const from = Math.max(this.meta('rung') || 0, Date.now() - 6e4), q = JSON.parse(this.meta('bells') || '[]').find(q => q.at > from); if (q) await this.ctx.storage.setAlarm(Math.max(q.at, Date.now() + 50)); else await this.ctx.storage.deleteAlarm(); }
  async alarm() { const now = Date.now(), rung = this.meta('rung') || 0, l = JSON.parse(this.meta('bells') || '[]').filter(q => q.at > rung && q.at <= now + 400), due = l.filter(q => now - q.at < q.x * 1000); if (l.length) this.meta('rung', l.at(-1).at); for (const q of due) await Promise.all(this.all('SELECT no, sub FROM subs').map(s => this.carry(s, q.b, q.x))); await this.wind(); }
  async tryOut(dev, b) { const s = this.one('SELECT no, sub FROM subs WHERE no=?', dev); return s ? {is: await this.carry(s, b, 300)} : {no: 'missing'}; }
  async carry({no, sub}, b, ttl) { let is = 0; const s = JSON.parse(sub); for (let k = 0; k < 2; k++) { try { const r = await fetch(s.endpoint, {method: 'POST', headers: {'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: String(ttl), urgency: 'high', authorization: await this.badge(s.endpoint)}, body: await sealed(s, b)}); is = r.status; if (is < 500 && is !== 429) { if (is >= 400) this.db.exec('UPDATE subs SET last=? WHERE no=?', `${is} ${(await r.text()).slice(0, 200)}`, no); break; } } catch (e) { is = 0; } await new Promise(r => setTimeout(r, 1500)); } if (is === 404 || is === 410) this.db.exec('DELETE FROM subs WHERE no=?', no); return is; }
  async badge(to) { const {pub, own} = await this.pushKey(), aud = new URL(to).origin, j = o => url64(enc.encode(JSON.stringify(o))), t = `${j({typ: 'JWT', alg: 'ES256'})}.${j({aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: this.meta('home') || 'https://workers.dev'})}`, k = await crypto.subtle.importKey('jwk', own, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign']); return `vapid t=${t}.${url64(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, k, enc.encode(t)))}, k=${pub}`; }

  leaveKey(slot, b) { this.db.exec('DELETE FROM pairs WHERE till<?', Date.now()); this.db.exec('INSERT OR REPLACE INTO pairs(slot,b,till) VALUES(?,?,?)', slot, b, Date.now() + 6e5); }
  takeKey(slot) { const w = this.meta('tries')?.split(' ') || ['0', '0'], fresh = Date.now() - +w[0] > 6e5, n = fresh ? 0 : +w[1]; if (n > 40) return 'busy'; const r = this.one('SELECT b FROM pairs WHERE slot=? AND till>?', slot, Date.now()); if (!r) { this.meta('tries', `${fresh ? Date.now() : w[0]} ${n + 1}`); return null; } this.db.exec('DELETE FROM pairs WHERE slot=?', slot); return r.b; }
  async fetch(req) {
    const [what, n] = new URL(req.url).pathname.split('/').filter(Boolean), dev = +req.headers.get('x-dev'); try {
      if (what === 'since') return say(this.since(+n || 0, dev));
      if (what === 'docs') { const t = await req.text(); if (t.length > DOCS) return no('too large', 413); const l = JSON.parse(t); if (!Array.isArray(l) || l.length > 60 || l.some(d => !NAME.test(d.k))) return no('what', 400); return say(this.take(l, dev)); }
    } catch (e) { return lost(e); }
    if (what !== 'live' || req.headers.get('upgrade') !== 'websocket') return no('what', 400); // a device that is open listens here
    const [mine, theirs] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(theirs); theirs.serializeAttachment({dev}); theirs.send(JSON.stringify({seq: this.meta('seq') || 0})); return new Response(null, {status: 101, webSocket: mine, headers: {'sec-websocket-protocol': 'planner'}});
  }
  webSocketMessage() {} webSocketClose(w, code) { try { w.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} } webSocketError() {}
}
export class Shelf extends DurableObject { // pictures, reels and handwriting, in locked pieces
  constructor(ctx, env) { super(ctx, env); this.db = ctx.storage.sql; this.db.exec('CREATE TABLE IF NOT EXISTS parts(id TEXT, i INTEGER, b BLOB, PRIMARY KEY(id,i))'); }
  async fetch(req) {
    const [id, i] = new URL(req.url).pathname.split('/').filter(Boolean); try {
      if (req.method === 'PUT') { const b = await req.arrayBuffer(); if (b.byteLength > PART) return no('too large', 413); this.db.exec('INSERT OR REPLACE INTO parts(id,i,b) VALUES(?,?,?)', id, +i, b); return say({ok: 1}); }
      const b = this.db.exec('SELECT b FROM parts WHERE id=? AND i=?', id, +i).toArray()[0]?.b; return b ? new Response(b, {headers: {'content-type': 'application/octet-stream', 'cache-control': 'no-store'}}) : no('missing', 404);
    } catch (e) { return lost(e); }
  }
  drop(id) { this.db.exec('DELETE FROM parts WHERE id=?', id); }
}
async function sealed(s, text) { // the envelope every push service asks for (RFC 8291): only the browser it is meant for can open it
  const theirs = unurl(s.p256dh), auth = unurl(s.auth), pair = await crypto.subtle.generateKey({name: 'ECDH', namedCurve: 'P-256'}, true, ['deriveBits']), mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)), join = (...l) => { const o = new Uint8Array(l.reduce((n, q) => n + q.length, 0)); let i = 0; for (const q of l) { o.set(q, i); i += q.length; } return o; };
  const both = await crypto.subtle.deriveBits({name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, {name: 'ECDH', namedCurve: 'P-256'}, false, [])}, pair.privateKey, 256), draw = async (salt, key, info, n) => new Uint8Array(await crypto.subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt, info}, await crypto.subtle.importKey('raw', key, 'HKDF', false, ['deriveBits']), n * 8));
  const key = await draw(auth, both, join(enc.encode('WebPush: info\0'), theirs, mine), 32), salt = crypto.getRandomValues(new Uint8Array(16)), aes = await crypto.subtle.importKey('raw', await draw(salt, key, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']), iv = await draw(salt, key, enc.encode('Content-Encoding: nonce\0'), 12);
  return join(salt, new Uint8Array([0, 0, 16, 0, 65]), mine, new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, aes, join(enc.encode(text), new Uint8Array([2])))));
}
