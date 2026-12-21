// Minimal DOM/timer/chrome stand-ins for the popup and content-script VM
// tests. This is deliberately tiny: it only implements the properties and
// methods those scripts touch while loading and while the tests drive a
// specific UI path. It is not a browser and should not grow into one.

class FakeClassList {
  constructor() {
    this._items = new Set();
  }

  _sync(value) {
    this._items = new Set(String(value || '').split(/\s+/).filter(Boolean));
  }

  add(...names) {
    for (const name of names) {
      if (name) this._items.add(String(name));
    }
  }

  remove(...names) {
    for (const name of names) this._items.delete(String(name));
  }

  contains(name) {
    return this._items.has(String(name));
  }

  toggle(name, force) {
    const next = force === undefined ? !this.contains(name) : Boolean(force);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }

  get value() {
    return [...this._items].join(' ');
  }

  toString() {
    return this.value;
  }
}

function parseSimpleSelector(selector) {
  return selector.match(/(#[\w-]+|\.[\w-]+|\[[^\]]+\]|[a-zA-Z][\w-]*)/g) || [];
}

function matchesSimple(element, selector) {
  for (const token of parseSimpleSelector(selector)) {
    if (token.startsWith('#')) {
      if (element.id !== token.slice(1)) return false;
    } else if (token.startsWith('.')) {
      if (!element.classList.contains(token.slice(1))) return false;
    } else if (token.startsWith('[')) {
      const body = token.slice(1, -1);
      const eq = body.indexOf('=');
      if (eq === -1) {
        if (!element.hasAttribute(body)) return false;
      } else {
        const name = body.slice(0, eq);
        const value = body.slice(eq + 1).replace(/^["']|["']$/g, '');
        if (element.getAttribute(name) !== value) return false;
      }
    } else if (element.tagName !== token.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function matchesSelector(element, selector) {
  const trimmed = selector.trim();
  if (!trimmed) return false;
  const groups = splitTopLevel(trimmed, (ch) => ch === ',');
  if (groups.length > 1) {
    return groups.some((part) => matchesSelector(element, part.trim()));
  }

  // Descendant combinators only; the tests never need child or sibling ones.
  const parts = splitTopLevel(trimmed, (ch) => /\s/.test(ch));
  if (!matchesSimple(element, parts[parts.length - 1])) return false;
  let ancestor = element.parentNode;
  let index = parts.length - 2;
  while (ancestor && index >= 0) {
    if (matchesSimple(ancestor, parts[index])) index -= 1;
    ancestor = ancestor.parentNode;
  }
  return index < 0;
}

// Split on a delimiter only outside [...] attribute selectors, so a space or
// comma inside an attribute value (for example aria-label="Post your reply")
// is not mistaken for a combinator.
function splitTopLevel(selector, isDelimiter) {
  const parts = [];
  let current = '';
  let depth = 0;
  for (const ch of selector) {
    if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);

    if (depth === 0 && isDelimiter(ch)) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.ownerDocument = ownerDocument;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.nodeName = this.tagName;
    this.parentNode = null;
    this.children = [];
    this.attributes = Object.create(null);
    this.classList = new FakeClassList();
    this.dataset = {};
    this.style = {};
    this.id = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.readOnly = false;
    this.placeholder = '';
    this.title = '';
    this.type = '';
    this.tabIndex = 0;
    this.value = '';
    this.offsetWidth = 120;
    this.offsetHeight = 40;
    this.isContentEditable = false;
    this._textContent = '';
    this._connected = false;
    this._listeners = new Map();
  }

  get className() {
    return this.classList.value;
  }

  set className(value) {
    this.classList._sync(value);
  }

  get textContent() {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join('');
    }
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value ?? '');
    for (const child of this.children) child.parentNode = null;
    this.children = [];
  }

  get innerText() {
    return this.textContent;
  }

  set innerText(value) {
    this.textContent = value;
  }

  get innerHTML() {
    return '';
  }

  set innerHTML(_value) {
    this.textContent = '';
  }

  get isConnected() {
    return this._connected || this === this.ownerDocument.body
      || this === this.ownerDocument.documentElement;
  }

  _setConnected(value) {
    this._connected = value;
    for (const child of this.children) child._setConnected(value);
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    child._setConnected(true);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index === -1) return child;
    this.children.splice(index, 1);
    child.parentNode = null;
    child._setConnected(false);
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  setAttribute(name, value) {
    const text = String(value);
    if (name === 'class') this.className = text;
    else if (name === 'id') this.id = text;
    else if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_m, letter) => letter.toUpperCase());
      this.dataset[key] = text;
    } else if (name === 'hidden') {
      this.hidden = true;
    }
    this.attributes[name] = text;
  }

  getAttribute(name) {
    if (name === 'class') return this.className;
    if (name === 'id') return this.id;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_m, letter) => letter.toUpperCase());
      return key in this.dataset ? String(this.dataset[key]) : null;
    }
    return name in this.attributes ? this.attributes[name] : null;
  }

  hasAttribute(name) {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
    if (name === 'class') this.classList._sync('');
    if (name === 'id') this.id = '';
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const listeners = this._listeners.get(type);
    if (!listeners) return;
    const index = listeners.indexOf(listener);
    if (index !== -1) listeners.splice(index, 1);
  }

  dispatchEvent(event) {
    if (!event.target) event.target = this;
    const path = [];
    let node = this;
    while (node) {
      path.push(node);
      node = node.parentNode;
    }
    if (this !== this.ownerDocument) path.push(this.ownerDocument);

    for (const current of path) {
      event.currentTarget = current;
      const listeners = current._listeners?.get(event.type) || [];
      for (const listener of [...listeners]) {
        listener.call(current, event);
        if (event._stopImmediatePropagation) break;
      }
      if (event._stopPropagation) break;
    }
    return !event.defaultPrevented;
  }

  querySelectorAll(selector) {
    const matches = [];
    const walk = (element) => {
      for (const child of element.children) {
        if (matchesSelector(child, selector)) matches.push(child);
        walk(child);
      }
    };
    walk(this);
    return matches;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    let current = this;
    while (current) {
      if (matchesSelector(current, selector)) return current;
      current = current.parentNode;
    }
    return null;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click() {
    return this.dispatchEvent(makeEvent('click', { bubbles: true }));
  }

  getBoundingClientRect() {
    return {
      left: 10,
      top: 10,
      right: 130,
      bottom: 50,
      width: this.offsetWidth,
      height: this.offsetHeight,
    };
  }
}

class FakeDocument {
  constructor() {
    this._byId = new Map();
    this._listeners = new Map();
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.documentElement._connected = true;
    this.activeElement = this.body;
    this.readyState = 'complete';
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  createTextNode(text) {
    const node = new FakeElement('#text', this);
    node.textContent = text;
    return node;
  }

  getElementById(id) {
    if (!this._byId.has(id)) {
      const element = this.createElement('div');
      element.id = id;
      this._byId.set(id, element);
    }
    return this._byId.get(id);
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  contains(node) {
    return this.documentElement.contains(node);
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const listeners = this._listeners.get(type);
    if (!listeners) return;
    const index = listeners.indexOf(listener);
    if (index !== -1) listeners.splice(index, 1);
  }

  dispatchEvent(event) {
    event.target = event.target || this;
    event.currentTarget = this;
    for (const listener of [...(this._listeners.get(event.type) || [])]) {
      listener.call(this, event);
      if (event._stopImmediatePropagation) break;
    }
    return !event.defaultPrevented;
  }

  execCommand() {
    return true;
  }

  createRange() {
    return {
      selectNodeContents() {},
      collapse() {},
    };
  }
}

class FakeWindow {
  constructor(ownerDocument) {
    this.document = ownerDocument;
    this.innerWidth = 1024;
    this.innerHeight = 768;
    this._listeners = new Map();
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const listeners = this._listeners.get(type);
    if (!listeners) return;
    const index = listeners.indexOf(listener);
    if (index !== -1) listeners.splice(index, 1);
  }

  dispatchEvent(event) {
    event.target = event.target || this;
    event.currentTarget = this;
    for (const listener of [...(this._listeners.get(event.type) || [])]) {
      listener.call(this, event);
    }
    return !event.defaultPrevented;
  }

  getSelection() {
    return {
      removeAllRanges() {},
      addRange() {},
      toString() { return ''; },
    };
  }
}

export function makeEvent(type, properties = {}) {
  return {
    type,
    bubbles: properties.bubbles !== false,
    defaultPrevented: false,
    _stopPropagation: false,
    _stopImmediatePropagation: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._stopPropagation = true; },
    stopImmediatePropagation() {
      this._stopPropagation = true;
      this._stopImmediatePropagation = true;
    },
    ...properties,
  };
}

export function createFakeTimers() {
  let nextId = 1;
  const pending = new Map();

  const setTimeout = (fn, delay = 0, ...args) => {
    const id = nextId++;
    pending.set(id, { fn, delay, args, repeat: false });
    return id;
  };
  const setInterval = (fn, delay = 0, ...args) => {
    const id = nextId++;
    pending.set(id, { fn, delay, args, repeat: true });
    return id;
  };
  const clearTimeout = (id) => { pending.delete(id); };
  const clearInterval = clearTimeout;

  const runAll = () => {
    for (let guard = 0; guard < 50; guard += 1) {
      if (pending.size === 0) return;
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, timer] of entries) timer.fn(...timer.args);
    }
    throw new Error('fake timers did not settle');
  };

  return {
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
    pending,
    runAll,
  };
}

export function createFakeDom() {
  const document = new FakeDocument();
  const window = new FakeWindow(document);
  const timers = createFakeTimers();

  class DataTransfer {
    constructor() { this.data = {}; }
    setData(type, value) { this.data[type] = value; }
    getData(type) { return this.data[type] || ''; }
  }

  class ClipboardEvent {
    constructor(type, options = {}) {
      Object.assign(this, makeEvent(type, { bubbles: options.bubbles !== false }));
      this.clipboardData = options.clipboardData || new DataTransfer();
    }
  }

  class InputEvent {
    constructor(type, options = {}) {
      Object.assign(this, makeEvent(type, { bubbles: options.bubbles !== false }));
      this.data = options.data;
      this.inputType = options.inputType;
    }
  }

  class MutationObserver {
    constructor(callback) { this.callback = callback; }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  }

  return {
    document,
    window,
    timers,
    globals: {
      window,
      document,
      Element: FakeElement,
      HTMLElement: FakeElement,
      MutationObserver,
      DataTransfer,
      ClipboardEvent,
      InputEvent,
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      requestAnimationFrame: (fn) => timers.setTimeout(fn, 16),
      cancelAnimationFrame: (id) => timers.clearTimeout(id),
    },
  };
}

export function createFakeChrome({
  storage = {},
  granted = true,
  runtimeMessage = { state: 'connected', ok: true },
} = {}) {
  const store = { ...storage };
  const setCalls = [];
  const removeCalls = [];
  const messageCalls = [];

  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const list = typeof keys === 'string'
            ? [keys]
            : Array.isArray(keys)
              ? keys
              : Object.keys(keys || {});
          const result = {};
          for (const key of list) {
            if (key in store) result[key] = store[key];
          }
          return result;
        },
        async set(items) {
          setCalls.push({ ...items });
          Object.assign(store, items);
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          removeCalls.push(list);
          for (const key of list) delete store[key];
        },
      },
      onChanged: {
        addListener() {},
        removeListener() {},
      },
    },
    permissions: {
      async contains() { return granted; },
      async request() { return granted; },
      onAdded: { addListener() {} },
      onRemoved: { addListener() {} },
    },
    runtime: {
      lastError: undefined,
      async sendMessage(message) {
        messageCalls.push(message);
        return runtimeMessage;
      },
      onMessage: { addListener() {} },
    },
  };

  return { chrome, store, setCalls, removeCalls, messageCalls };
}

export function createVmContext(globals) {
  const context = {
    URL,
    console: {
      log() {},
      warn() {},
      error() {},
    },
    ...globals,
  };
  return context;
}
