// Keeps one home game and the connections to it. The rules are in room.js.

import { DurableObject } from 'cloudflare:workers';
import { Room } from './room.js';

const EXPIRE_MS = 12 * 3600_000; // without anyone doing anything
const SILENT_MS = 75_000; // clients ping every 25 seconds
const MAX_MESSAGE = 1000;

/** Not Math.random: nobody should be able to work out the next cards. */
const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

const isToken = (x) => typeof x === 'string' && /^[\w-]{16,64}$/.test(x);

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Answered without waking the room up.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const kept = await ctx.storage.get('room');
      this.room = kept ? new Room(kept.state, random, Math.random) : null;
      this.used = kept?.used ?? 0;
      this.alarmAt = await ctx.storage.getAlarm();
    });
  }

  get expired() {
    return !this.room || Date.now() > this.used + EXPIRE_MS;
  }

  /** Makes a room with its first player in it. False when this number is in use. */
  async create(settings, token, name) {
    if (!this.expired) return false;
    this.room = Room.create(settings, random, Math.random);
    this.room.join(token, name, Date.now());
    await this.keep(true);
    return true;
  }

  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ since: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The players with a connection that still answers. */
  tokens(except) {
    const now = Date.now();
    const found = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const { token, since } = ws.deserializeAttachment() ?? {};
      const heard = Math.max(since ?? 0, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
      if (token && ws !== except && ws.readyState === WebSocket.OPEN && now - heard < SILENT_MS) found.add(token);
    }
    return found;
  }

  send(ws, message) {
    try {
      ws.send(JSON.stringify(message));
    } catch { /* it is closing */ }
  }

  each(tell) {
    for (const ws of this.ctx.getWebSockets()) {
      const { token } = ws.deserializeAttachment() ?? {};
      if (token) tell(ws, token);
    }
  }

  /** Stores the room, sets the next alarm, and shows everyone where things stand. */
  async keep(active) {
    const now = Date.now();
    if (active) this.used = now;
    this.ctx.storage.put('room', { state: this.room.save(), used: this.used });
    this.each((ws, token) => {
      const player = this.room.find(token);
      if (player && !player.left) this.send(ws, { t: 'state', ...this.room.view(token, now) });
    });
    await this.schedule();
  }

  async schedule() {
    // Without a time limit nothing else would notice that the player to act has gone.
    const watch = this.room.actor && !this.room.state.deadline ? Date.now() + SILENT_MS : 0;
    const at = this.room.wake || watch || this.used + EXPIRE_MS + 1000;
    // An alarm that comes too early does no harm: it sets the next one. Times are whole milliseconds: with a
    // fraction the alarm comes just before the room is due, and the one set then for the same moment is lost.
    if (this.alarmAt && this.alarmAt <= at) return;
    this.alarmAt = at;
    await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    this.alarmAt = null;
    if (!this.room) return;
    if (this.expired) {
      this.each((ws) => { this.send(ws, { t: 'gone' }); ws.close(1000, 'expired'); });
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    const now = Date.now();
    const moved = this.room.presence(this.tokens(), now);
    if (this.room.tick(now) || moved) await this.keep(false);
    else await this.schedule();
  }

  async webSocketMessage(ws, text) {
    if (typeof text !== 'string' || text.length > MAX_MESSAGE) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (this.expired) {
      this.send(ws, { t: 'gone' });
      return;
    }
    const { room } = this;
    const now = Date.now();
    if (msg.t === 'hello') {
      if (!isToken(msg.token)) return;
      const known = room.find(msg.token);
      if (!known || known.left) {
        // Not in the room yet: the first message asks, the second brings a name.
        const error = msg.name === undefined ? 'who' : room.join(msg.token, msg.name, now);
        if (error) {
          this.send(ws, { t: 'who', error: error === 'who' ? null : error, host: room.host?.name ?? null, started: !room.state.settings.cash && room.state.phase !== 'lobby' });
          return;
        }
      }
      ws.serializeAttachment({ token: msg.token, since: now });
      room.presence(this.tokens(), now);
      await this.keep(true);
      return;
    }
    const { token } = ws.deserializeAttachment() ?? {};
    if (!token) return;
    if (msg.t === 'chat') {
      const i = room.say(token, msg.i, now);
      const { id } = room.find(token) ?? {};
      if (i >= 0) this.each((other) => this.send(other, { t: 'chat', id, i }));
      return;
    }
    room.presence(this.tokens(), now);
    room.tick(now);
    const error = room.handle(token, msg, now);
    // Someone who left hears nothing more from the room.
    if (msg.t === 'leave' && !error) {
      this.each((other, t) => {
        if (t !== token) return;
        this.send(other, { t: 'left' });
        other.serializeAttachment({ since: now });
      });
      room.presence(this.tokens(), now);
    }
    if (error) this.send(ws, { t: 'error', error });
    await this.keep(!error);
  }

  async webSocketClose(ws) {
    await this.gone(ws);
  }

  async webSocketError(ws) {
    await this.gone(ws);
  }

  async gone(ws) {
    if (this.room && this.room.presence(this.tokens(ws), Date.now())) await this.keep(false);
  }
}
