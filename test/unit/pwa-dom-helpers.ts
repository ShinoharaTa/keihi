// hooks を使う画面を、応答の順番まで決めて動かすための最小の DOM と fetch のまね（ブラウザも jsdom も使わない）。
// preact が触る所だけを持つ。見た目・フォーカス・スクロールは確かめられない（それは ui-check で見る）。
import type { Win } from '../../pwa/src/nav/router.ts';

type Listener = (e: unknown) => void;

export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  style: Record<string, unknown> = { setProperty: () => {} };
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<Listener>>();
  value = '';
  disabled = false;
  checked = false;
  nodeType: number;
  localName: string;
  data: string;
  ownerDocument: unknown = null;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  constructor(nodeType: number, localName: string, data = '') {
    this.nodeType = nodeType;
    this.localName = localName;
    this.data = data;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get nextSibling() {
    const xs = this.parentNode?.childNodes ?? [];
    return xs[xs.indexOf(this) + 1] ?? null;
  }
  get attributes() {
    return [...this.attrs].map(([name, value]) => ({ name, value }));
  }
  insertBefore(n: FakeNode, ref: FakeNode | null) {
    n.remove();
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n);
    else this.childNodes.splice(i, 0, n);
    n.parentNode = this;
    return n;
  }
  appendChild(n: FakeNode) {
    return this.insertBefore(n, null);
  }
  removeChild(n: FakeNode) {
    this.childNodes = this.childNodes.filter((x) => x !== n);
    n.parentNode = null;
    return n;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  contains(n: FakeNode | null): boolean {
    return n === this || this.childNodes.some((c) => c.contains(n));
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  get isConnected(): boolean {
    return this.parentNode !== null;
  }
  get offsetParent() {
    return this.parentNode;
  }
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  addEventListener(t: string, f: Listener) {
    (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(f);
  }
  removeEventListener(t: string, f: Listener) {
    this.listeners.get(t)?.delete(f);
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  focus() {}
  showModal() {}
  scrollIntoView() {}
  get text(): string {
    return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.text).join('');
  }
  all(tag: string): FakeNode[] {
    return this.childNodes.flatMap((c) => [...(c.localName === tag ? [c] : []), ...c.all(tag)]);
  }
}

// global に置く。戻り値で元に戻す。
export function installDom(): () => void {
  const el = (_: unknown, t: string) => new FakeNode(1, t);
  const doc = Object.assign(new FakeNode(9, '#document'), {
    createElement: (t: string) => el(null, t),
    createElementNS: el,
    createTextNode: (s: string) => new FakeNode(3, '#text', s),
    getElementById: () => null,
    documentElement: new FakeNode(1, 'html'),
    visibilityState: 'visible',
  });
  const put: Record<string, unknown> = {
    document: doc,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
    cancelAnimationFrame: (h: NodeJS.Timeout) => clearTimeout(h),
    window: globalThis,
  };
  const old = Object.keys(put).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  for (const [k, value] of Object.entries(put)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  return () => {
    for (const [k, d] of old) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
}

// 応答の順番をテストが決める fetch。routes に無い URL は待たせたままにし、reply で返す。
export function fakeFetch(routes: Record<string, unknown>) {
  type Wait = { url: string; method: string; resolve: (r: Response) => void };
  const waiting: Wait[] = [];
  const old = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const hit = method === 'GET' ? routes[url] : undefined;
    if (hit !== undefined) return Promise.resolve(json(hit));
    return new Promise<Response>((resolve) => waiting.push({ url, method, resolve }));
  }) as typeof fetch;
  return {
    routes,
    waiting,
    reply(part: string, body: unknown, status = 200) {
      const i = waiting.findIndex((w) => `${w.method} ${w.url}`.includes(part));
      if (i < 0) throw new Error(`待っている通信が無い: ${part}（${waiting.map((w) => `${w.method} ${w.url}`).join(', ')}）`);
      waiting.splice(i, 1)[0]!.resolve(json(body, status));
    },
    restore: () => void (globalThis.fetch = old),
  };
}

// ブラウザの履歴のまね。戻る・進むで popstate（と hashchange）を呼ぶ。
export function fakeWin(hash = '', keep?: { url: string; state: unknown }[]) {
  const stack = keep ?? [{ url: `/${hash}`, state: null as unknown }];
  let i = stack.length - 1;
  const on = new Map<string, Set<() => void>>();
  const fire = (t: string) => on.get(t)?.forEach((f) => f());
  const pop = (d: number) => {
    if (!stack[i + d]) return;
    i += d;
    fire('popstate');
    fire('hashchange');
  };
  const win = {
    location: {
      get hash() {
        const u = stack[i]!.url;
        return u.includes('#') ? u.slice(u.indexOf('#')) : '';
      },
    },
    history: {
      get state() {
        return stack[i]!.state;
      },
      pushState: (state: unknown, _t: string, url: string) => {
        stack.splice(i + 1);
        stack.push({ url, state: structuredClone(state) });
        i++;
      },
      replaceState: (state: unknown, _t: string, url: string) => {
        stack[i] = { url, state: structuredClone(state) };
      },
      back: () => pop(-1),
      scrollRestoration: 'auto' as ScrollRestoration,
    },
    scrollY: 0,
    addEventListener: (t: string, f: () => void) => void (on.get(t) ?? on.set(t, new Set()).get(t)!).add(f),
    removeEventListener: (t: string, f: () => void) => void on.get(t)?.delete(f),
  };
  return {
    win: win as Win & { scrollY: number },
    stack,
    url: () => stack[i]!.url,
    forward: () => pop(1),
    // アドレス欄でハッシュを書き換える
    type: (hash: string) => {
      stack.splice(i + 1);
      stack.push({ url: `/${hash}`, state: null });
      i++;
      fire('popstate');
      fire('hashchange');
    },
    fire,
  };
}
