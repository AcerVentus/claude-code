// The main screen: chat list on the left, conversation on the right.

import { deliveryState, isImageMime } from '../engine.js';
import { avatar, confirmDialog, fill, h, icon, iconButton, saveFile, toast } from './dom.js';
import { clock, dayKey, dayLabel, errorText, fileSize, lastSeen, linkify, listTime, missedText, previewText, sendErrorText, systemText } from './format.js';
import { openContactInfo, openGroupInfo, openNewChat, openNewGroup, openSettings } from './dialogs.js';

const PAGE = 80;
const GROUP_GAP = 5 * 60 * 1000;
// Photos load as they come into view, a few at a time; big ones wait for a tap.
const IMAGE_LOADS_AT_ONCE = 3;
const AUTO_IMAGE_BYTES = 6 * 1024 * 1024;

const CANCELLED = Symbol('cancelled');
/** One decrypted copy per message, never shared between messages. */
const imageKey = (msg) => `${msg.sender}:${msg.id}`;

const STATE_TEXT = {
  starting: 'Starting…',
  connecting: 'Connecting…',
  offline: 'Offline. Messages will be sent when you are back online.',
};

export class AppView {
  /** @param {import('../engine.js').Engine} engine @param {HTMLElement} root */
  constructor(engine, root) {
    this.engine = engine;
    this.root = root;
    this.active = null;
    this.conv = null;
    this.limit = PAGE;
    this.loaded = 0;
    this.reply = null;
    this.file = null;
    this.filter = '';
    this.drafts = new Map();
    this.blobUrls = new Map();
    this.nodes = new Map();
    this.offs = [];
    this.listRun = 0;
    this.messageRun = 0;
    this.menu = null;
    this.unreadTotal = 0;
    this.sending = false;
    this.lastOwnN = undefined;
    this.nameCounts = null;
    this.imageObserver = null;
    this.imageQueue = [];
    this.imageWaiting = new WeakMap();
    this.imageLoads = 0;
    this.closeViewer = null;
  }

  mount() {
    const e = this.engine;
    this.listEl = h('ul', { class: 'chat-list', role: 'list' });
    this.bannerEl = h('div', { class: 'banner hidden', role: 'status' });
    this.meEl = h('button', { class: 'me', type: 'button', title: 'Settings', onclick: () => openSettings(this) });
    this.searchEl = h('input', {
      class: 'search-input',
      type: 'search',
      placeholder: 'Search chats',
      'aria-label': 'Search chats',
      oninput: () => {
        this.filter = this.searchEl.value.trim().toLowerCase();
        this.refreshList();
      },
    });
    const sidebar = h(
      'aside',
      { class: 'sidebar' },
      h(
        'header',
        { class: 'side-head' },
        this.meEl,
        h(
          'div',
          { class: 'side-actions' },
          iconButton('chat', 'New chat', () => openNewChat(this)),
          iconButton('group', 'New group', () => openNewGroup(this)),
          iconButton('settings', 'Settings', () => openSettings(this)),
        ),
      ),
      this.bannerEl,
      h('label', { class: 'search' }, icon('search', 18), this.searchEl),
      this.listEl,
      h('footer', { class: 'side-foot' }, icon('lock', 14), 'End-to-end encrypted'),
    );

    this.emptyEl = h(
      'div',
      { class: 'empty-state' },
      h('div', { class: 'empty-mark' }, icon('lock', 34)),
      h('h2', { text: 'Sotto' }),
      h('p', { text: 'Pick a chat, or start a new one. Only you and the people you talk to can read what is said here.' }),
      h('button', { class: 'button button-primary', type: 'button', onclick: () => openNewChat(this) }, 'Start a chat'),
    );
    this.convEl = this.buildConversation();
    this.mainEl = h('main', { class: 'chat' }, this.emptyEl, this.convEl);
    this.appEl = h('div', { class: 'app', dataset: { view: 'list' } }, sidebar, this.mainEl);
    fill(this.root, this.appEl);

    this.offs.push(
      e.on('conversations', () => {
        this.refreshList();
        this.refreshConversation();
      }),
      e.on('messages', (conv) => {
        if (conv === this.active) this.refreshMessages();
      }),
      e.on('typing', (conv) => {
        if (conv === this.active) this.refreshHeader();
        this.refreshList();
      }),
      e.on('presence', () => this.refreshHeader()),
      e.on('contacts', () => {
        this.nameCounts = null;
        this.refreshList();
        this.refreshConversation();
        if (this.active) this.refreshMessages();
      }),
      e.on('account', () => {
        this.nameCounts = null;
        this.refreshMe();
      }),
      e.on('state', () => this.refreshBanner()),
      e.on('incoming', (info) => this.onIncoming(info)),
    );
    const onVisible = () => this.maybeMarkRead();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    const onKey = (event) => {
      if (event.key === 'Escape' && this.menu) this.closeMenu();
    };
    document.addEventListener('keydown', onKey);
    this.offs.push(
      () => document.removeEventListener('visibilitychange', onVisible),
      () => window.removeEventListener('focus', onVisible),
      () => document.removeEventListener('keydown', onKey),
    );

    this.refreshMe();
    this.refreshBanner();
    this.refreshList();
    this.showConversation(false);
  }

  destroy() {
    for (const off of this.offs) off();
    this.offs = [];
    this.closeMenu();
    this.releaseImages();
  }

  /** Frees the decrypted photos of the chat that was open. */
  releaseImages() {
    this.closeViewer?.();
    this.imageObserver?.disconnect();
    this.imageObserver = null;
    for (const job of this.imageQueue) job.reject(CANCELLED);
    this.imageQueue = [];
    for (const url of this.blobUrls.values()) URL.revokeObjectURL(url);
    this.blobUrls.clear();
  }

  /**
   * Display names are chosen freely and can repeat. Where one could be taken
   * for another contact, or for the user, the username (which is unique and
   * pinned) is shown next to it.
   * @returns {string | null} "@username" when the name alone is ambiguous
   */
  handleIfAmbiguous(id) {
    const contact = this.engine.contacts.get(id);
    if (!contact) return null;
    if (!this.nameCounts) {
      const counts = new Map([[this.engine.account.displayName.toLowerCase(), 1]]);
      for (const c of this.engine.contacts.values()) {
        const key = c.displayName.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      this.nameCounts = counts;
    }
    return this.nameCounts.get(contact.displayName.toLowerCase()) > 1 ? `@${contact.username}` : null;
  }

  // ------------------------------------------------------------- sidebar

  refreshMe() {
    const a = this.engine.account;
    fill(this.meEl, 
      avatar(a.id, a.displayName),
      h('span', { class: 'me-text' }, h('strong', { text: a.displayName }), h('span', { class: 'muted', text: `@${a.username}` })),
    );
  }

  refreshBanner() {
    const text = STATE_TEXT[this.engine.state];
    this.bannerEl.textContent = text ?? '';
    this.bannerEl.classList.toggle('hidden', !text);
  }

  convTitle(conv) {
    return conv.type === 'group' ? conv.group.name : this.engine.nameOf(conv.peer);
  }

  async refreshList() {
    const run = ++this.listRun;
    const convs = await this.engine.conversations();
    if (run !== this.listRun) return;
    let unread = 0;
    const items = [];
    for (const conv of convs) {
      unread += conv.unread ?? 0;
      const title = this.convTitle(conv);
      const contact = conv.type === 'direct' ? this.engine.contacts.get(conv.peer) : null;
      const searchable = contact ? `${title} @${contact.username}`.toLowerCase() : title.toLowerCase();
      if (this.filter && !searchable.includes(this.filter)) continue;
      const typing = this.typingText(conv);
      const preview = typing ?? previewText(conv.last, this.engine, conv.type === 'group');
      items.push(
        h(
          'li',
          null,
          h(
            'button',
            {
              class: `chat-item${conv.id === this.active ? ' is-active' : ''}`,
              type: 'button',
              dataset: { conv: conv.id },
              onclick: () => this.open(conv.id),
            },
            avatar(conv.type === 'group' ? conv.group.id : conv.peer, title, 'md', conv.type === 'group'),
            h(
              'span',
              { class: 'chat-item-main' },
              h(
                'span',
                { class: 'chat-item-top' },
                h('span', { class: 'chat-item-title' }, title, contact && this.handleIfAmbiguous(contact.id) ? h('span', { class: 'handle', text: ` ${this.handleIfAmbiguous(contact.id)}` }) : null),
                contact?.verified && !contact.keyChange ? h('span', { class: 'verified', title: 'Verified', 'aria-label': 'Verified', role: 'img' }, icon('shield', 14)) : null,
                contact?.keyChange ? h('span', { class: 'chat-item-flag', title: 'Security key changed' }, icon('alert', 14)) : null,
                h('span', { class: 'chat-item-time', text: conv.last ? listTime(conv.last.at) : '' }),
              ),
              h(
                'span',
                { class: 'chat-item-bottom' },
                h('span', { class: `chat-item-preview${typing ? ' is-typing' : ''}`, text: preview || 'No messages yet' }),
                conv.unread ? h('span', { class: 'badge', 'aria-label': `${conv.unread} unread`, text: conv.unread > 99 ? '99+' : String(conv.unread) }) : null,
              ),
            ),
          ),
        ),
      );
    }
    if (items.length === 0) {
      items.push(
        h('li', { class: 'chat-list-empty' }, this.filter ? 'No chats match your search.' : 'No chats yet. Start one with the buttons above.'),
      );
    }
    fill(this.listEl, ...items);
    this.unreadTotal = unread;
    document.title = unread > 0 ? `(${unread}) Sotto` : 'Sotto';
  }

  typingText(conv) {
    const users = this.engine.typing.get(conv.id);
    if (!users || users.size === 0) return null;
    if (conv.type === 'direct') return 'typing…';
    const names = [...users.keys()].filter((id) => conv.group.members.includes(id)).map((id) => this.engine.nameOf(id));
    if (names.length === 0) return null;
    return names.length === 1 ? `${names[0]} is typing…` : `${names.length} people are typing…`;
  }

  // -------------------------------------------------------- conversation

  buildConversation() {
    this.headAvatar = h('span', { class: 'head-avatar' });
    this.headTitle = h('strong', { class: 'head-title' });
    this.headSub = h('span', { class: 'head-sub muted' });
    const openInfo = () => this.openInfo();
    const head = h(
      'header',
      { class: 'chat-head' },
      iconButton('back', 'Back to chats', () => this.close(), 'back-button'),
      h('button', { class: 'head-main', type: 'button', title: 'Details', onclick: openInfo }, this.headAvatar, h('span', { class: 'head-text' }, this.headTitle, this.headSub)),
      iconButton('info', 'Details', openInfo),
    );
    this.noticeEl = h('div', { class: 'notice-bar hidden' });
    this.messagesEl = h('div', { class: 'messages-inner' });
    this.scroller = h('div', { class: 'messages', tabindex: '0', onscroll: () => this.onScroll() }, this.messagesEl);

    this.replyBar = h('div', { class: 'composer-extra hidden' });
    this.fileBar = h('div', { class: 'composer-extra hidden' });
    this.fileInput = h('input', { type: 'file', class: 'hidden', onchange: () => this.pickFile(this.fileInput.files[0]) });
    this.input = h('textarea', {
      class: 'composer-input',
      rows: '1',
      placeholder: 'Message',
      'aria-label': 'Message',
      maxlength: '8000',
      oninput: () => this.onInput(),
      onkeydown: (event) => this.onComposerKey(event),
      onpaste: (event) => this.onPaste(event),
      onblur: () => this.active && this.engine.sendTyping(this.active, false),
    });
    this.sendButton = h('button', { class: 'send-button', type: 'button', title: 'Send', 'aria-label': 'Send', onclick: () => this.send() }, icon('send'));
    this.composerEl = h(
      'footer',
      { class: 'composer' },
      this.replyBar,
      this.fileBar,
      h('div', { class: 'composer-row' }, iconButton('attach', 'Attach a file', () => this.fileInput.click()), this.input, this.sendButton, this.fileInput),
    );
    this.closedEl = h('footer', { class: 'composer-closed hidden' });

    const el = h('section', { class: 'conversation hidden' }, head, this.noticeEl, this.scroller, this.composerEl, this.closedEl);
    el.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
    });
    el.addEventListener('drop', (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (file) {
        event.preventDefault();
        this.pickFile(file);
      }
    });
    return el;
  }

  showConversation(show) {
    this.convEl.classList.toggle('hidden', !show);
    this.emptyEl.classList.toggle('hidden', show);
    this.appEl.dataset.view = show ? 'chat' : 'list';
  }

  /** Opens a conversation by id. */
  async open(id) {
    const changed = this.active !== id;
    if (changed) {
      // Switch the composer over before anything asynchronous happens, so
      // that text typed during the switch can never go to the previous chat.
      if (this.active) {
        this.drafts.set(this.active, this.input.value);
        this.engine.sendTyping(this.active, false);
      }
      this.active = id;
      this.conv = null;
      this.limit = PAGE;
      this.lastOwnN = undefined;
      this.nodes.clear();
      this.messagesEl.replaceChildren();
      this.releaseImages();
      this.closeMenu();
      this.setReply(null);
      this.setFile(null);
      this.input.value = this.drafts.get(id) ?? '';
      this.resizeInput();
    }
    const conv = await this.engine.conversation(id);
    if (this.active !== id) return;
    if (!conv) {
      this.close();
      return;
    }
    this.conv = conv;
    this.showConversation(true);
    this.refreshConversation();
    await this.refreshMessages({ toBottom: changed });
    this.refreshList();
    if (!window.matchMedia('(pointer: coarse)').matches) this.input.focus();
  }

  close() {
    if (this.active) {
      this.drafts.set(this.active, this.input.value);
      this.engine.sendTyping(this.active, false);
    }
    this.active = null;
    this.conv = null;
    this.nodes.clear();
    this.messagesEl.replaceChildren();
    this.releaseImages();
    this.closeMenu();
    this.showConversation(false);
    this.refreshList();
  }

  openInfo() {
    if (!this.conv) return;
    if (this.conv.type === 'group') openGroupInfo(this, this.conv.id);
    else openContactInfo(this, this.conv.peer);
  }

  /** Re-reads the open conversation and updates everything around the messages. */
  async refreshConversation() {
    if (!this.active) return;
    const id = this.active;
    const conv = await this.engine.conversation(id);
    if (this.active !== id) return;
    if (!conv || conv.hidden) {
      this.close();
      return;
    }
    this.conv = conv;
    this.refreshHeader();

    const contact = conv.type === 'direct' ? this.engine.contacts.get(conv.peer) : null;
    let closed = null;
    let notice = null;
    if (conv.type === 'group') {
      if (conv.group.status === 'left') closed = 'You left this group.';
      else if (conv.group.status === 'removed') closed = 'You were removed from this group.';
      const flagged = conv.group.members.filter((m) => this.engine.contacts.get(m)?.keyChange);
      if (!closed && flagged.length > 0) {
        notice = h('span', null, `Security key changed for ${flagged.map((m) => this.engine.nameOf(m)).join(', ')}. They will not receive your messages until you review it in their contact details.`);
      }
    } else if (contact?.gone) {
      closed = 'This account no longer exists.';
    } else if (contact?.blocked) {
      closed = h('span', null, 'You blocked this contact. ', h('button', { class: 'link', type: 'button', onclick: () => this.engine.setBlocked(contact.id, false) }, 'Unblock'));
    } else if (contact?.keyChange) {
      notice = h(
        'span',
        null,
        icon('alert', 16),
        ` The security key for ${contact.displayName} has changed. This should never happen on its own. Messages will not be sent until you review it. `,
        h('button', { class: 'link', type: 'button', onclick: () => openContactInfo(this, contact.id) }, 'Review'),
      );
    }
    fill(this.noticeEl, ...(notice ? [notice] : []));
    this.noticeEl.classList.toggle('hidden', !notice);
    fill(this.closedEl, ...(closed ? [closed] : []));
    this.closedEl.classList.toggle('hidden', !closed);
    this.composerEl.classList.toggle('hidden', Boolean(closed));
  }

  refreshHeader() {
    const conv = this.conv;
    if (!conv) return;
    const title = this.convTitle(conv);
    fill(this.headAvatar, avatar(conv.type === 'group' ? conv.group.id : conv.peer, title, 'md', conv.type === 'group'));
    const peer = conv.type === 'direct' ? this.engine.contacts.get(conv.peer) : null;
    fill(
      this.headTitle,
      title,
      peer?.verified && !peer.keyChange ? h('span', { class: 'verified', title: 'Verified', 'aria-label': 'Verified', role: 'img' }, icon('shield', 15)) : null,
    );
    const typing = this.typingText(conv);
    let sub;
    if (typing) {
      sub = typing;
    } else if (conv.type === 'group') {
      const n = conv.group.members.length;
      sub = conv.group.status === 'active' ? `${n} member${n === 1 ? '' : 's'}` : 'No longer a member';
    } else {
      // The username is always in view: it, not the display name, is the identity.
      const presence = this.engine.presence.get(conv.peer);
      const handle = peer ? `@${peer.username}` : '';
      if (presence?.online) sub = `${handle} · online`;
      else if (presence?.lastSeen) sub = `${handle} · ${lastSeen(presence.lastSeen)}`;
      else sub = handle;
    }
    this.headSub.textContent = sub;
    this.headSub.classList.toggle('is-typing', Boolean(typing));
  }

  // ------------------------------------------------------------ messages

  async refreshMessages({ toBottom = false, keepAnchor = false } = {}) {
    if (!this.active) return;
    const id = this.active;
    const run = ++this.messageRun;
    const messages = await this.engine.messages(id, this.limit);
    if (run !== this.messageRun || this.active !== id) return;
    this.loaded = messages.length;

    const scroller = this.scroller;
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    const hadOwnTail = this.lastOwnN;

    const isGroup = this.conv?.type === 'group';
    const next = new Map();
    const children = [];
    let prev = null;
    for (const msg of messages) {
      const day = dayKey(msg.ts);
      if (!prev || dayKey(prev.ts) !== day) {
        const key = `day:${day}`;
        const label = dayLabel(msg.ts);
        const existing = this.nodes.get(key);
        const node = existing && existing.sig === label ? existing : { el: h('div', { class: 'day' }, h('span', { text: label })), sig: label };
        next.set(key, node);
        children.push(node.el);
        prev = null;
      }
      const continued = Boolean(prev && prev.kind === 'msg' && msg.kind === 'msg' && prev.sender === msg.sender && msg.ts - prev.ts < GROUP_GAP);
      const key = `m:${msg.n}`;
      const sig = this.signature(msg, continued, isGroup);
      const existing = this.nodes.get(key);
      const node = existing && existing.sig === sig ? existing : { el: this.buildMessage(msg, continued, isGroup), sig };
      next.set(key, node);
      children.push(node.el);
      prev = msg;
    }
    if (messages.length === 0) {
      children.push(h('div', { class: 'messages-empty' }, icon('lock', 18), h('span', { text: 'Messages here are end-to-end encrypted. Say hello.' })));
    }
    this.nodes = next;
    fill(this.messagesEl, ...children);

    const lastOwn = [...messages].reverse().find((m) => m.sender === this.engine.me && m.kind === 'msg');
    this.lastOwnN = lastOwn?.n ?? 0;
    const sentNew = this.lastOwnN > (hadOwnTail ?? 0) && hadOwnTail !== undefined;
    if (toBottom || nearBottom || sentNew) scroller.scrollTop = scroller.scrollHeight;
    else if (keepAnchor) scroller.scrollTop = scroller.scrollHeight - fromBottom;
    this.maybeMarkRead();
  }

  signature(msg, continued, isGroup) {
    if (msg.kind === 'sys') return `s|${systemText(msg.sys, this.engine)}`;
    const own = msg.sender === this.engine.me;
    return JSON.stringify([
      msg.text,
      msg.deleted ? 1 : 0,
      msg.att ? [msg.att.blob ?? msg.att.local, msg.att.name] : 0,
      msg.re ? msg.re.id : 0,
      own ? [deliveryState(msg), msg.error ?? 0, msg.missed ?? 0] : 0,
      continued ? 1 : 0,
      isGroup && !own ? [this.engine.nameOf(msg.sender), this.handleIfAmbiguous(msg.sender)] : 0,
      msg.ts,
    ]);
  }

  buildMessage(msg, continued, isGroup) {
    if (msg.kind === 'sys') {
      return h('div', { class: `system${msg.sys.k === 'undecryptable' ? ' system-warn' : ''}` }, h('span', { text: systemText(msg.sys, this.engine) }));
    }
    const own = msg.sender === this.engine.me;
    const bubble = h('div', { class: 'bubble' });
    if (isGroup && !own && !continued) {
      let hash = 0;
      for (let i = 0; i < msg.sender.length; i++) hash = (hash * 31 + msg.sender.charCodeAt(i)) >>> 0;
      const handle = this.handleIfAmbiguous(msg.sender);
      bubble.append(
        h('div', { class: 'bubble-sender', style: { '--hue': String(hash % 360) } }, this.engine.nameOf(msg.sender), handle ? h('span', { class: 'handle', text: ` ${handle}` }) : null),
      );
    }
    if (msg.deleted) {
      bubble.append(h('div', { class: 'bubble-deleted' }, icon('block', 14), own ? 'You deleted this message' : 'This message was deleted'));
    } else {
      if (msg.re) bubble.append(this.buildQuote(msg));
      if (msg.att) bubble.append(this.buildAttachment(msg));
      if (msg.text) {
        const text = h('div', { class: 'bubble-text' });
        for (const part of linkify(msg.text)) {
          // dir="ltr" keeps an address reading in its true order whatever surrounds it.
          text.append(part.href ? h('a', { href: part.href, target: '_blank', rel: 'noopener noreferrer', dir: 'ltr', text: part.text }) : part.text);
        }
        bubble.append(text);
      }
    }
    const meta = h('div', { class: 'bubble-meta' }, h('time', { text: clock(msg.ts) }));
    if (own && !msg.deleted) {
      const state = deliveryState(msg);
      const names = { queued: 'clock', pending: 'clock', sent: 'check', delivered: 'checks', read: 'checks', failed: 'alert' };
      const labels = { queued: 'Waiting to send', pending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not sent' };
      meta.append(h('span', { class: `tick tick-${state}`, title: labels[state], 'aria-label': labels[state], role: 'img' }, icon(names[state], 15)));
    }
    bubble.append(meta);
    if (own && msg.status === 'failed' && !msg.deleted) {
      bubble.append(
        h(
          'div',
          { class: 'bubble-failed' },
          sendErrorText(msg.error),
          ' · ',
          h('button', { class: 'link', type: 'button', onclick: () => this.engine.retryMessage(msg.conv, msg.n) }, 'Try again'),
        ),
      );
    }
    const missed = own && !msg.deleted && msg.status !== 'failed' ? missedText(msg.missed, this.engine) : null;
    if (missed) bubble.append(h('div', { class: 'bubble-failed' }, missed));
    const menuButton = iconButton('more', 'Message options', (event) => this.openMenu(event.currentTarget, msg), 'bubble-menu');
    return h('div', { class: `row ${own ? 'row-out' : 'row-in'}${continued ? ' row-cont' : ''}`, dataset: { n: String(msg.n) } }, bubble, menuButton);
  }

  buildQuote(msg) {
    const author = h('strong', { text: msg.re.from === this.engine.me ? 'You' : this.engine.nameOf(msg.re.from) });
    const body = h('span', { text: '…' });
    const quote = h('div', { class: 'quote' }, author, body);
    this.engine.referenced(msg.conv, msg.re).then(
      (original) => {
        if (!original) body.textContent = 'Original message unavailable';
        else if (original.deleted) body.textContent = 'Deleted message';
        else body.textContent = original.text ?? (original.att ? (isImageMime(original.att.mime) ? 'Photo' : original.att.name) : '');
        if (original) {
          quote.classList.add('quote-link');
          quote.addEventListener('click', () => this.scrollToMessage(original.n));
        }
      },
      () => {
        body.textContent = 'Original message unavailable';
      },
    );
    return quote;
  }

  scrollToMessage(n) {
    const node = this.nodes.get(`m:${n}`);
    if (!node) return;
    node.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.el.classList.add('row-flash');
    setTimeout(() => node.el.classList.remove('row-flash'), 1200);
  }

  buildAttachment(msg) {
    const att = msg.att;
    if (isImageMime(att.mime)) {
      const frame = h('button', { class: 'image-frame', type: 'button', 'aria-label': `Photo: ${att.name}` });
      if (att.w && att.h) frame.style.setProperty('aspect-ratio', `${att.w} / ${att.h}`);
      if (att.w) frame.style.setProperty('width', `${Math.min(att.w, 360)}px`);
      const status = h('span', { class: 'image-status' });
      frame.append(status);
      let started = false;
      const load = () => {
        if (started) return;
        started = true;
        status.textContent = 'Loading…';
        this.queueImage(msg).then(
          (url) => {
            const img = h('img', { alt: att.name, src: url, draggable: 'false' });
            img.addEventListener('load', () => {
              const s = this.scroller;
              if (s.scrollHeight - s.scrollTop - s.clientHeight < 200) s.scrollTop = s.scrollHeight;
            });
            fill(frame, img);
            frame.onclick = () => this.openViewer(msg, url);
          },
          (e) => {
            if (e === CANCELLED) return;
            status.textContent = errorText(e);
            frame.classList.add('image-failed');
            frame.onclick = null;
          },
        );
      };
      const own = msg.sender === this.engine.me;
      if (this.blobUrls.has(imageKey(msg))) {
        // Already decrypted for this chat: show it without a flicker.
        load();
      } else if (att.size > AUTO_IMAGE_BYTES && !own) {
        // A large photo is fetched only when asked for.
        status.textContent = `Show photo · ${fileSize(att.size)}`;
        frame.onclick = load;
      } else {
        this.whenVisible(frame, load);
      }
      return frame;
    }
    const button = h(
      'button',
      { class: 'file-chip', type: 'button', title: 'Download' },
      h('span', { class: 'file-icon' }, icon('file', 22)),
      h('span', { class: 'file-text' }, h('strong', { text: att.name }), h('span', { class: 'muted', text: fileSize(att.size) })),
      h('span', { class: 'file-action' }, icon('download', 18)),
    );
    button.addEventListener('click', () => this.download(msg, button));
    return button;
  }

  /** Runs `fn` once `el` is on, or close to, the screen. */
  whenVisible(el, fn) {
    if (typeof IntersectionObserver === 'undefined') {
      fn();
      return;
    }
    if (!this.imageObserver) {
      this.imageObserver = new IntersectionObserver(
        (entries, observer) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer.unobserve(entry.target);
            const run = this.imageWaiting.get(entry.target);
            this.imageWaiting.delete(entry.target);
            run?.();
          }
        },
        { root: this.scroller, rootMargin: '600px 0px' },
      );
    }
    this.imageWaiting.set(el, fn);
    this.imageObserver.observe(el);
  }

  /** Resolves to an object URL for a photo, loading only a few at a time. */
  queueImage(msg) {
    const known = this.blobUrls.get(imageKey(msg));
    if (known) return Promise.resolve(known);
    return new Promise((resolve, reject) => {
      this.imageQueue.push({ msg, resolve, reject, conv: this.active });
      this.pumpImages();
    });
  }

  pumpImages() {
    while (this.imageLoads < IMAGE_LOADS_AT_ONCE && this.imageQueue.length > 0) {
      // Newest first: those are the ones on screen when a chat opens.
      const job = this.imageQueue.pop();
      this.imageLoads += 1;
      this.imageUrl(job.msg, job.conv)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.imageLoads -= 1;
          this.pumpImages();
        });
    }
  }

  async imageUrl(msg, conv) {
    const key = imageKey(msg);
    const known = this.blobUrls.get(key);
    if (known) return known;
    const { bytes } = await this.engine.attachment(msg);
    // The chat was closed meanwhile: do not leave a decrypted copy behind.
    if (this.active !== conv) throw CANCELLED;
    const again = this.blobUrls.get(key);
    if (again) return again;
    const url = URL.createObjectURL(new Blob([bytes], { type: msg.att.mime }));
    this.blobUrls.set(key, url);
    return url;
  }

  async download(msg, button) {
    if (button) button.disabled = true;
    try {
      const { bytes } = await this.engine.attachment(msg);
      saveFile(bytes, msg.att.name);
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  openViewer(msg, url) {
    const att = msg.att;
    this.closeViewer?.();
    const close = () => {
      viewer.remove();
      document.removeEventListener('keydown', onKey);
      if (this.closeViewer === close) this.closeViewer = null;
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    const viewer = h(
      'div',
      { class: 'viewer', role: 'dialog', 'aria-label': att.name, onclick: (event) => event.target === viewer && close() },
      h(
        'div',
        { class: 'viewer-bar' },
        h('span', { class: 'viewer-name', text: att.name }),
        iconButton('download', 'Download', () => this.download(msg)),
        iconButton('close', 'Close', close),
      ),
      h('img', { src: url, alt: att.name }),
    );
    document.addEventListener('keydown', onKey);
    document.body.append(viewer);
    this.closeViewer = close;
  }

  onScroll() {
    this.closeMenu();
    if (this.scroller.scrollTop < 120 && this.loaded >= this.limit) {
      this.limit += PAGE;
      this.refreshMessages({ keepAnchor: true });
    }
  }

  maybeMarkRead() {
    if (!this.active || document.visibilityState !== 'visible') return;
    if (this.appEl.dataset.view !== 'chat') return;
    this.engine.markRead(this.active).catch(() => {});
  }

  // --------------------------------------------------------- message menu

  openMenu(anchor, msg) {
    this.closeMenu();
    const own = msg.sender === this.engine.me;
    const items = [];
    const add = (name, label, action, danger = false) =>
      items.push(
        h(
          'button',
          {
            class: `menu-item${danger ? ' menu-danger' : ''}`,
            type: 'button',
            role: 'menuitem',
            onclick: () => {
              this.closeMenu();
              action();
            },
          },
          icon(name, 17),
          label,
        ),
      );
    const active = this.conv && (this.conv.type === 'direct' || this.conv.group.status === 'active');
    if (!msg.deleted && active && msg.status !== 'failed') add('reply', 'Reply', () => this.setReply(msg));
    if (!msg.deleted && msg.text) {
      add('copy', 'Copy text', () => navigator.clipboard?.writeText(msg.text).then(() => toast('Copied'), () => toast('Could not copy', 'error')));
    }
    if (own && msg.status === 'failed') add('retry', 'Try again', () => this.engine.retryMessage(msg.conv, msg.n));
    add('trash', 'Delete for me', () => this.engine.deleteMessage(msg.conv, msg.n, false), true);
    if (own && !msg.deleted && msg.status !== 'failed') {
      add('trash', 'Delete for everyone', async () => {
        if (await confirmDialog('Delete for everyone?', 'The message will be removed for everyone in this chat. People may already have seen it.', { confirmLabel: 'Delete', danger: true })) {
          this.engine.deleteMessage(msg.conv, msg.n, true);
        }
      }, true);
    }
    const menu = h('div', { class: 'menu', role: 'menu' }, items);
    document.body.append(menu);
    const a = anchor.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(a.left, window.innerWidth - m.width - 8));
    const top = a.bottom + m.height + 8 > window.innerHeight ? Math.max(8, a.top - m.height - 4) : a.bottom + 4;
    menu.style.setProperty('left', `${left}px`);
    menu.style.setProperty('top', `${top}px`);
    const onDown = (event) => {
      if (!menu.contains(event.target)) this.closeMenu();
    };
    setTimeout(() => document.addEventListener('pointerdown', onDown), 0);
    this.menu = { el: menu, off: () => document.removeEventListener('pointerdown', onDown) };
    menu.querySelector('button')?.focus();
  }

  closeMenu() {
    if (!this.menu) return;
    this.menu.el.remove();
    this.menu.off();
    this.menu = null;
  }

  // -------------------------------------------------------------- composer

  setReply(msg) {
    this.reply = msg;
    if (!msg) {
      this.replyBar.classList.add('hidden');
      this.replyBar.replaceChildren();
      return;
    }
    const who = msg.sender === this.engine.me ? 'yourself' : this.engine.nameOf(msg.sender);
    const what = msg.text ?? (msg.att ? (isImageMime(msg.att.mime) ? 'Photo' : msg.att.name) : '');
    fill(this.replyBar, 
      icon('reply', 18),
      h('span', { class: 'extra-text' }, h('strong', { text: `Replying to ${who}` }), h('span', { class: 'muted', text: what })),
      iconButton('close', 'Cancel reply', () => this.setReply(null)),
    );
    this.replyBar.classList.remove('hidden');
    this.input.focus();
  }

  setFile(file) {
    this.file = file;
    this.fileInput.value = '';
    if (!file) {
      this.fileBar.classList.add('hidden');
      this.fileBar.replaceChildren();
      return;
    }
    fill(this.fileBar, 
      icon('file', 18),
      h('span', { class: 'extra-text' }, h('strong', { text: file.name || 'file' }), h('span', { class: 'muted', text: fileSize(file.size) })),
      iconButton('close', 'Remove file', () => this.setFile(null)),
    );
    this.fileBar.classList.remove('hidden');
  }

  pickFile(file) {
    if (!file) return;
    if (file.size === 0) {
      toast(errorText({ code: 'empty-file' }), 'error');
      return;
    }
    if (file.size > this.engine.config.maxAttachmentBytes) {
      toast(`${errorText({ code: 'too-large' })} The limit is ${fileSize(this.engine.config.maxAttachmentBytes)}.`, 'error');
      this.fileInput.value = '';
      return;
    }
    this.setFile(file);
    this.input.focus();
  }

  onPaste(event) {
    const file = [...(event.clipboardData?.files ?? [])][0];
    if (file) {
      event.preventDefault();
      this.pickFile(file);
    }
  }

  onInput() {
    this.resizeInput();
    if (this.active) this.engine.sendTyping(this.active, this.input.value.trim().length > 0);
  }

  resizeInput() {
    this.input.style.setProperty('height', 'auto');
    this.input.style.setProperty('height', `${Math.min(this.input.scrollHeight, 150)}px`);
  }

  onComposerKey(event) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    // On touch keyboards Enter makes a new line; the send button sends.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    this.send();
  }

  async send() {
    // Everything is captured up front: the message goes to the chat that was
    // open when Send was pressed, even if another one is opened meanwhile.
    const convId = this.active;
    if (!convId || this.sending) return;
    const text = this.input.value;
    const file = this.file;
    const reply = this.reply;
    if (!text.trim() && !file) return;
    this.sending = true;
    try {
      let attachment = null;
      if (file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        attachment = { bytes, name: file.name || 'file', mime: file.type || 'application/octet-stream' };
        if (isImageMime(attachment.mime)) {
          try {
            const bitmap = await createImageBitmap(file);
            attachment.width = bitmap.width;
            attachment.height = bitmap.height;
            bitmap.close();
          } catch {
            // Not decodable as an image: send it as an ordinary file.
            attachment.mime = 'application/octet-stream';
          }
        }
      }
      const replyTo = reply ? { id: reply.id, from: reply.sender } : null;
      await this.engine.sendMessage(convId, { text, file: attachment, replyTo });
      this.drafts.delete(convId);
      if (this.active === convId) {
        if (this.input.value === text) this.input.value = '';
        this.resizeInput();
        if (this.reply === reply) this.setReply(null);
        if (this.file === file) this.setFile(null);
        await this.refreshMessages({ toBottom: true });
      }
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      this.sending = false;
      this.input.focus();
    }
  }

  // --------------------------------------------------------- notifications

  onIncoming({ conv, sender, message }) {
    const visibleHere = conv === this.active && document.visibilityState === 'visible' && this.appEl.dataset.view === 'chat';
    if (visibleHere) return;
    if (!this.engine.settings.notifications || !('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible') return;
    this.engine.conversation(conv).then((record) => {
      if (!record) return;
      const title = record.type === 'group' ? `${this.engine.nameOf(sender)} in ${record.group.name}` : this.engine.nameOf(sender);
      const body = message.text ?? (message.att ? (isImageMime(message.att.mime) ? 'Photo' : message.att.name) : 'New message');
      try {
        const n = new Notification(title, { body, tag: conv });
        n.onclick = () => {
          window.focus();
          this.open(conv);
          n.close();
        };
      } catch {
        // Some browsers only allow notifications from a service worker.
      }
    });
  }
}
