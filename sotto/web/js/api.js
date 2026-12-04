// Talks to the server: JSON over HTTP for requests, a WebSocket for push.

import { b64, unb64 } from '../common/bytes.js';
import { authData } from '../common/identity.js';
import { sign } from '../common/primitives.js';

export class ApiError extends Error {
  /** @param {number} status 0 means the request never got an answer */
  constructor(status, code) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  /** Worth retrying later without changing anything. */
  get transient() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

const REQUEST_TIMEOUT = 30_000;
const TRANSFER_TIMEOUT = 5 * 60_000;

export class Api {
  /** @param {string} [baseUrl] origin of the server; empty for same-origin */
  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
    /** @type {null | {id: string, epoch: number, skPriv: Uint8Array}} */
    this.identity = null;
    this.tokenValue = null;
    this.tokenExpiresAt = 0;
    this.tokenPromise = null;
  }

  /** @param {{id: string, epoch: number, sk: {priv: string}} | null} account */
  setAccount(account) {
    this.identity = account ? { id: account.id, epoch: account.epoch, skPriv: unb64(account.sk.priv) } : null;
    this.tokenValue = null;
    this.tokenExpiresAt = 0;
    this.tokenPromise = null;
  }

  async raw(method, path, { json, body, token, timeout = REQUEST_TIMEOUT } = {}) {
    const headers = {};
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    if (body !== undefined) headers['Content-Type'] = 'application/octet-stream';
    if (token) headers.Authorization = `Bearer ${token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: json !== undefined ? JSON.stringify(json) : body,
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) {
        let code = 'error';
        try {
          code = (await response.json()).error || code;
        } catch {
          // non-JSON error body, e.g. from a proxy
        }
        throw new ApiError(response.status, code);
      }
      return response;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(0, 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks the server for a challenge and signs it for one purpose. */
  async signedChallenge(mode) {
    const me = this.identity;
    if (!me) throw new ApiError(401, 'unauthorized');
    const challenge = await (await this.raw('POST', '/api/auth/challenge', { json: { userId: me.id } })).json();
    let nonce;
    try {
      nonce = unb64(challenge.nonce);
    } catch {
      throw new ApiError(502, 'bad-response');
    }
    const sig = await sign(me.skPriv, authData(mode, me.id, me.epoch, nonce));
    return { nonce: challenge.nonce, sig: b64(sig) };
  }

  /**
   * Proves possession of the signing key and returns {token, expiresAt, epoch}.
   * @param {'login' | 'claim'} mode @param {object} [extra] sent along (a claim's new prekeys)
   */
  async authenticate(mode, extra = {}) {
    const me = this.identity;
    const proof = await this.signedChallenge(mode);
    const response = await this.raw('POST', '/api/auth/token', {
      json: { ...extra, userId: me.id, mode, epoch: me.epoch, ...proof },
    });
    const result = await response.json();
    if (this.identity === me) {
      me.epoch = result.epoch;
      this.tokenValue = result.token;
      this.tokenExpiresAt = result.expiresAt;
    }
    return result;
  }

  /** A valid access token, logging in if needed. Concurrent callers share one login. */
  async token() {
    if (this.tokenValue && this.tokenExpiresAt - Date.now() > 60_000) return this.tokenValue;
    if (!this.tokenPromise) {
      this.tokenPromise = this.authenticate('login').finally(() => {
        this.tokenPromise = null;
      });
    }
    return (await this.tokenPromise).token;
  }

  dropToken() {
    this.tokenValue = null;
    this.tokenExpiresAt = 0;
  }

  /** An authenticated request; logs in again once if the token was rejected. */
  async authed(method, path, options = {}) {
    try {
      return await this.raw(method, path, { ...options, token: await this.token() });
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401 || e.code !== 'unauthorized') throw e;
      this.dropToken();
      return this.raw(method, path, { ...options, token: await this.token() });
    }
  }

  // --------------------------------------------------------------- endpoints

  async config() {
    return (await this.raw('GET', '/api/config')).json();
  }

  async register(body) {
    return (await this.raw('POST', '/api/register', { json: body })).json();
  }

  /**
   * Starts a new device epoch (used after restoring a backup) and replaces
   * the account's published prekeys with ones this device holds.
   */
  async claim(prekeys) {
    return this.authenticate('claim', prekeys);
  }

  async userByName(username) {
    return (await (await this.authed('GET', `/api/users/by-username/${encodeURIComponent(username)}`)).json()).user;
  }

  async lookup(ids) {
    const users = [];
    for (let i = 0; i < ids.length; i += 200) {
      const page = await (await this.authed('POST', '/api/users/lookup', { json: { ids: ids.slice(i, i + 200) } })).json();
      users.push(...page.users);
    }
    return users;
  }

  async bundle(id) {
    return (await this.authed('GET', `/api/users/${id}/bundle`)).json();
  }

  async putPrekeys(body) {
    return (await this.authed('PUT', '/api/prekeys', { json: body })).json();
  }

  async putProfile(body) {
    return (await this.authed('PUT', '/api/profile', { json: body })).json();
  }

  async submit(submitId, envelopes) {
    return (await this.authed('POST', '/api/messages', { json: { submitId, envelopes } })).json();
  }

  /** @param {Uint8Array} bytes already encrypted */
  async uploadBlob(bytes) {
    return (await this.authed('POST', '/api/blobs', { body: bytes, timeout: TRANSFER_TIMEOUT })).json();
  }

  /** @returns {Promise<Uint8Array>} */
  async downloadBlob(id) {
    const response = await this.authed('GET', `/api/blobs/${id}`, { timeout: TRANSFER_TIMEOUT });
    try {
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new ApiError(0, 'network');
    }
  }

  /** Deleting is irreversible, so it takes a signature made for that purpose, not just a token. */
  async deleteAccount() {
    const proof = await this.signedChallenge('delete');
    return (await this.authed('DELETE', '/api/account', { json: proof })).json();
  }

  socketUrl() {
    const base = this.baseUrl || globalThis.location.origin;
    return base.replace(/^http/, 'ws') + '/ws';
  }
}

export const CLOSE = { REPLACED: 4001, SUPERSEDED: 4002, DELETED: 4003, UNAUTHORIZED: 4401 };

const PING_EVERY = 25_000;
const SILENCE_LIMIT = 70_000;

/**
 * One WebSocket connection attempt. Authenticates, then hands every server
 * message to onMessage. It never reconnects by itself: the owner decides.
 */
export class Socket {
  /**
   * @param {Api} api
   * @param {{onMessage: (m: any) => void, onClose: (code: number) => void}} handlers
   */
  constructor(api, handlers) {
    this.api = api;
    this.handlers = handlers;
    this.ws = null;
    this.closed = false;
    this.lastHeard = 0;
    this.timer = null;
  }

  async open() {
    let token;
    try {
      token = await this.api.token();
    } catch (e) {
      // Only the server's own, explicit answers count. A 404 from a proxy
      // or a misrouted request must not look like a deleted account.
      const explicit = e instanceof ApiError ? `${e.status} ${e.code}` : '';
      this.finish(explicit === '409 superseded' ? CLOSE.SUPERSEDED : explicit === '404 unknown-user' ? CLOSE.DELETED : 0);
      return;
    }
    if (this.closed) return;
    let ws;
    try {
      ws = new WebSocket(this.api.socketUrl());
    } catch {
      this.finish(0);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.lastHeard = Date.now();
      ws.send(JSON.stringify({ type: 'auth', token }));
      this.timer = setInterval(() => {
        if (Date.now() - this.lastHeard > SILENCE_LIMIT) {
          this.close();
          return;
        }
        this.send({ type: 'ping' });
      }, PING_EVERY);
    };
    ws.onmessage = (event) => {
      this.lastHeard = Date.now();
      if (this.closed || typeof event.data !== 'string') return;
      let m;
      try {
        m = JSON.parse(event.data);
      } catch {
        return;
      }
      if (m && typeof m === 'object') this.handlers.onMessage(m);
    };
    ws.onclose = (event) => {
      if (event.code === CLOSE.UNAUTHORIZED) this.api.dropToken();
      this.finish(event.code);
    };
    ws.onerror = () => {};
  }

  send(message) {
    if (!this.closed && this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  finish(code) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.handlers.onClose(code);
  }

  /** Closes without waiting for the server; onClose fires immediately. */
  close() {
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onmessage = null;
      try {
        this.ws.close();
      } catch {
        // already closed
      }
    }
    this.finish(0);
  }
}
