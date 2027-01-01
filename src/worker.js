import { DurableObject } from 'cloudflare:workers';
const NAH_MS = 2000, IDLE_MS = 7200000;
const T = { df:['Detonating Feline',4], ub:['Unstrap Bomb',6], p:['Pass',4], n:['Nah',5], h:['Hurt',4], hm:['Help Me',4], fg:['Future Gaze',5], mm:['Mixy Mix',4], lc:['Lobster Cat',4], cc:['Cow Cat',4], bc:['Building Cat',4], hbc:['Hairy Buttcrack Cat',4], c:['Catorotac',4] };
// Standard rules. The host's setup can change any of them; every value is clamped here.
const BASE_RULES = { counts: Object.fromEntries(Object.entries(T).map(([k, v]) => [k, v[1]])), hand: 5, ub: 1, bombs: 'auto', extra: 0, nahMs: NAH_MS, peek: 3, spare: 2 };
const int = (v, lo, hi, d) => Number.isFinite(+v) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, Math.round(+v))) : d;
function cleanSetup(s) {
  const r = s?.rules || {}, m = s?.meta || {};
  const ids = a => Array.isArray(a) ? a.filter(x => typeof x === 'string' && /^[a-z]{1,12}$/.test(x)).slice(0, 24) : [];
  const counts = src => Object.fromEntries(Object.keys(T).filter(k => src?.[k] !== undefined).map(k => [k, int(src[k], 0, 20, BASE_RULES.counts[k])]));
  const custom = {};
  for (const k of ['hand', 'ub', 'extra', 'nahMs', 'peek', 'spare']) if (Number.isFinite(m.custom?.[k])) custom[k] = m.custom[k];
  if (['auto', 'all'].includes(m.custom?.bombs)) custom.bombs = m.custom.bombs;
  custom.counts = counts(m.custom?.counts);
  return {
    rules: { counts: { ...BASE_RULES.counts, ...counts(r.counts) }, hand: int(r.hand, 3, 10, 5), ub: int(r.ub, 0, 3, 1), bombs: r.bombs === 'all' ? 'all' : 'auto',
      extra: int(r.extra, 0, 10, 0), nahMs: int(r.nahMs, 1500, 6000, NAH_MS), peek: int(r.peek, 1, 5, 3), spare: int(r.spare, 0, 20, 2) },
    meta: { games: ids(m.games), exps: ids(m.exps), presets: ids(m.presets), custom }
  };
}
const rnd = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const mix = a => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

export default {
  fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname !== '/ws') return env.ASSETS.fetch(req);
    const room = u.searchParams.get('room') || '';
    if (!/^\d{3}$/.test(room) || req.headers.get('Upgrade') !== 'websocket') return new Response('Bad request', { status: 400 });
    return env.ROOMS.getByName(room).fetch(req);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { this.S = await ctx.storage.get('S'); });
  }
  online(token, skip) { return this.ctx.getWebSockets().some(w => w !== skip && w.readyState === 1 && w.deserializeAttachment()?.t === token); }

  async fetch(req) {
    const q = new URL(req.url).searchParams;
    const [client, ws] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    const done = () => new Response(null, { status: 101, webSocket: client });
    const fail = e => { ws.send(JSON.stringify({ err: e })); ws.close(4000, e); return done(); };
    const token = (q.get('token') || '').slice(0, 40), name = (q.get('name') || '').trim().slice(0, 14) || 'Player';
    let S = this.S;
    const empty = !this.ctx.getWebSockets().some(w => w !== ws && w.deserializeAttachment());
    if (S && empty && Date.now() - S.touched > IDLE_MS) S = this.S = undefined;
    if (!token) return fail('bad');
    if (q.get('create')) {
      if (S && !S.players.some(p => p.token === token)) return fail('taken');
      if (!S) S = this.S = { room: q.get('room'), players: [], phase: 'lobby', log: [], seq: 0 };
    }
    if (!S) return fail('noroom');
    if (!S.players.some(p => p.token === token)) {
      if (S.phase !== 'lobby') return fail('started');
      if (S.players.length >= 5) return fail('full');
      S.players.push({ token, name, alive: true, hand: [] });
    }
    ws.serializeAttachment({ t: token });
    await this.save();
    return done();
  }

  async save() {
    this.S.touched = Date.now();
    await this.ctx.storage.put('S', this.S);
    this.broadcast();
  }

  broadcast(skip) {
    const S = this.S;
    if (!S) return;
    const socks = this.ctx.getWebSockets().filter(w => w !== skip && w.readyState === 1);
    const host = S.players.findIndex(p => this.online(p.token, skip));
    for (const ws of socks) {
      const t = ws.deserializeAttachment()?.t, me = S.players.findIndex(p => p.token === t);
      if (me < 0) continue;
      const P = S.pend;
      ws.send(JSON.stringify({
        room: S.room, me, host, phase: S.phase, turn: S.turn, turns: S.turns,
        players: S.players.map(p => ({ name: p.name, alive: p.alive, n: p.hand.length, on: this.online(p.token, skip) })),
        hand: S.players[me].hand, note: S.players[me].note, flash: S.flash, log: S.log,
        deckN: S.deck?.length || 0, bombs: S.deck?.filter(c => c.k === 'df').length || 0, disc: S.disc || [],
        pend: P && { by: P.by, last: P.last, target: P.target, kind: P.kind, nahs: P.nahs, want: P.want, id: P.id },
        left: S.phase === 'nah' ? Math.max(0, S.until - Date.now()) : 0, nahMs: this.rules().nahMs, setup: S.setup || null,
        peek: S.peek?.p === me ? S.peek.cards : null,
        drawn: S.phase === 'boom' || S.phase === 'end' ? S.drawn : null
      }));
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 3000 || !this.S) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    const me = this.S.players.findIndex(p => p.token === ws.deserializeAttachment()?.t);
    if (me < 0 || !this.act(me, m, ws)) return;
    if (this.S.phase === 'nah' && (m.t === 'play' || m.t === 'nah')) {
      this.S.until = Date.now() + this.rules().nahMs;
      await this.ctx.storage.setAlarm(this.S.until);
    }
    await this.save();
  }
  webSocketClose(ws) { this.broadcast(ws); }
  webSocketError(ws) { this.broadcast(ws); }

  async alarm() {
    if (this.S?.phase !== 'nah') return;
    this.resolve();
    await this.save();
  }

  rules() { return this.S.setup?.rules || BASE_RULES; }
  say(s, boom) { const S = this.S; S.log = [s, ...S.log].slice(0, 12); if (boom) S.flash = { id: ++S.seq, text: s }; }
  note(i, s) { this.S.players[i].note = { id: ++this.S.seq, text: s }; }
  next() { const S = this.S; do S.turn = (S.turn + 1) % S.players.length; while (!S.players[S.turn].alive); S.turns = 1; S.hit = false; }
  endOne() { if (--this.S.turns < 1) this.next(); }
  checkEnd() { const S = this.S; if (S.players.filter(p => p.alive).length < 2) S.phase = 'end'; }
  explode(i) {
    const S = this.S, p = S.players[i];
    p.alive = false;
    S.disc.push(...p.hand.splice(0));
    this.say(`💥 ${p.name} exploded!`, true);
  }
  deal() {
    const S = this.S, R = this.rules(), n = S.players.length;
    let id = 0;
    // Extra copies reuse the artwork and jokes of the originals
    const make = (k, count) => mix(Array.from({ length: count }, (_, i) => ({ k, i: i % T[k][1] + 1, id: ++id, s: 1 + rnd(1e9) })));
    let deck = mix(Object.keys(T).filter(k => k !== 'df' && k !== 'ub').flatMap(k => make(k, R.counts[k])));
    const size = Math.min(R.hand, Math.floor(deck.length / n));
    // Spare Unstraps in the draw pile: always 2 unless the setup says otherwise. 20 means "All Unstraps In".
    const want = R.spare ?? 2, spare = want >= 20 ? Math.max(2, R.counts.ub - n * R.ub) : want;
    const ubs = make('ub', n * R.ub + spare);
    // There are always enough Felines to leave one survivor
    const bombs = R.bombs === 'all' ? Math.max(n - 1, R.counts.df + R.extra) : n - 1 + R.extra;
    for (const p of S.players) { p.alive = true; p.note = null; p.hand = [...ubs.splice(0, R.ub), ...deck.splice(deck.length - size, size)]; }
    S.deck = mix(deck.concat(ubs, make('df', bombs)));
    Object.assign(S, { disc: [], turn: rnd(n), turns: 1, hit: false, phase: 'turn', pend: null, peek: null, drawn: null, flash: null, log: ['Cards dealt.'] });
  }
  give(from, to, idx) {
    const S = this.S, c = S.players[from].hand.splice(idx, 1)[0];
    S.players[to].hand.push(c);
    this.note(to, `You got ${T[c.k][0]}`);
    this.note(from, `${S.players[to].name} took your ${T[c.k][0]}`);
  }

  // Returns true when the state changed
  act(i, m, ws) {
    const S = this.S, p = S.players[i], P = S.pend, host = S.players.findIndex(x => this.online(x.token));
    const mine = S.turn === i && p.alive;
    if (m.t === 'leave' && (S.phase === 'lobby' || S.phase === 'end')) {
      S.players.splice(i, 1); S.phase = 'lobby'; ws.serializeAttachment(null); ws.close(1000, 'left'); return true;
    }
    if (m.t === 'setup') {
      if (i !== host || !['lobby', 'end'].includes(S.phase)) return false;
      S.setup = cleanSetup(m.setup); return true;
    }
    if (m.t === 'start') {
      if (i !== host || !['lobby', 'end'].includes(S.phase)) return false;
      if (S.phase === 'end') S.players = S.players.filter(x => this.online(x.token));
      if (S.players.length < 2) return false;
      this.deal(); return true;
    }
    if (S.phase === 'lobby' || S.phase === 'end') return false;
    if (m.t === 'kick') {
      const v = S.players[m.p];
      if (i !== host || !v?.alive || this.online(v.token)) return false;
      const involved = S.turn === m.p || (P && P.target === m.p);
      this.explode(m.p);
      if (involved) { S.phase = 'turn'; if (S.turn === m.p) this.next(); }
      this.checkEnd(); return true;
    }
    if (m.t === 'play') {
      if (S.phase !== 'turn' || !mine || !Array.isArray(m.ids)) return false;
      const ids = [...new Set(m.ids)], cs = ids.map(id => p.hand.find(c => c.id === id));
      if (!cs.length || cs.some(c => !c)) return false;
      const kinds = new Set(cs.map(c => c.k)).size;
      const kind = cs.length === 1 ? (['p','h','hm','fg','mm'].includes(cs[0].k) ? cs[0].k : null)
        : cs.length < 4 && kinds === 1 ? (cs.length === 2 ? 'pair' : 'trio')
        : cs.length === 5 && kinds === 5 ? 'five' : null;
      if (!kind) return false;
      const v = S.players[m.target];
      if (['hm','pair','trio'].includes(kind) && (!v || !v.alive || m.target === i || (kind !== 'trio' && !v.hand.length))) return false;
      if (kind === 'trio' && (!T[m.want] || m.want === 'df')) return false;
      if (kind === 'five' && !S.disc.some(c => c.id === m.pick && c.k !== 'df')) return false;
      p.hand = p.hand.filter(c => !ids.includes(c.id));
      S.disc.push(...cs); S.peek = null;
      S.pend = { id: ++S.seq, kind, by: i, last: i, nahs: 0, target: ['hm','pair','trio'].includes(kind) ? m.target : null, want: kind === 'trio' ? m.want : null, pick: m.pick };
      S.phase = 'nah';
      this.say(`${p.name} played ${cs.map(c => T[c.k][0]).join(' + ')}${S.pend.target != null ? ' on ' + v.name : ''}${S.pend.want ? ', wants ' + T[m.want][0] : ''}`);
      return true;
    }
    if (m.t === 'nah') {
      const at = p.hand.findIndex(c => c.k === 'n');
      if (S.phase !== 'nah' || !p.alive || P.last === i || m.pend !== P.id || m.nahs !== P.nahs || at < 0) return false;
      S.disc.push(...p.hand.splice(at, 1)); P.nahs++; P.last = i;
      this.say(`${p.name}: NAH!`); return true;
    }
    if (m.t === 'draw') {
      if (S.phase !== 'turn' || !mine) return false;
      const c = S.deck.pop(); S.peek = null;
      if (c.k !== 'df') { p.hand.push(c); this.note(i, `You drew ${T[c.k][0]}`); this.say(`${p.name} drew a card`); this.endOne(); }
      else if (p.hand.some(x => x.k === 'ub')) { S.drawn = c; S.phase = 'boom'; this.say(`${p.name} drew a DETONATING FELINE!`, true); }
      else { S.disc.push(c); this.explode(i); this.next(); this.checkEnd(); }
      return true;
    }
    if (m.t === 'place') {
      if (S.phase !== 'boom' || !mine) return false;
      const at = p.hand.findIndex(c => c.k === 'ub');
      S.disc.push(...p.hand.splice(at, 1));
      const pos = Math.max(0, Math.min(S.deck.length, Math.floor(+m.pos) || 0));
      S.deck.splice(S.deck.length - pos, 0, S.drawn);
      S.drawn = null; S.phase = 'turn'; this.say(`${p.name} unstrapped it. The Feline is back in the deck.`); this.endOne();
      return true;
    }
    if (m.t === 'give') {
      const at = p.hand.findIndex(c => c.id === m.id);
      if (S.phase !== 'give' || P.target !== i || at < 0) return false;
      this.give(i, S.turn, at); S.phase = 'turn'; return true;
    }
    if (m.t === 'grab') {
      if (S.phase !== 'pick' || !mine || !S.players[P.target].hand[m.i]) return false;
      this.give(P.target, i, m.i); S.phase = 'turn'; return true;
    }
    return false;
  }

  resolve() {
    const S = this.S, P = S.pend, k = P.kind, me = S.players[S.turn], v = S.players[P.target];
    S.phase = 'turn';
    if (P.nahs % 2) return this.say('Cancelled!');
    if (k === 'p') this.endOne();
    if (k === 'h') { const n = S.hit ? S.turns + 2 : 2; this.next(); S.turns = n; S.hit = true; }
    if (k === 'mm') { mix(S.deck); this.say('Deck mixed'); }
    if (k === 'fg') S.peek = { p: S.turn, cards: S.deck.slice(-this.rules().peek).reverse() };
    if (k === 'hm' && v.alive && v.hand.length) S.phase = 'give';
    if (k === 'pair' && v.alive && v.hand.length) { mix(v.hand); S.phase = 'pick'; }
    if (k === 'trio') {
      const at = v.hand.findIndex(c => c.k === P.want);
      if (at < 0) this.say(`${v.name} didn’t have it`); else this.give(P.target, S.turn, at);
    }
    if (k === 'five') {
      const at = S.disc.findIndex(c => c.id === P.pick);
      if (at >= 0) { me.hand.push(...S.disc.splice(at, 1)); this.note(S.turn, 'Card taken from the discard pile'); }
    }
  }
}
