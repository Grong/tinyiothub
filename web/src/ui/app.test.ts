import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import "./app.js";
import "./views/chat.js";

beforeEach(async () => {
  // The console still renders Chinese copy; force the locale so assertions
  // stay stable regardless of the jsdom navigator language.
  await i18n.setLocale("zh-CN");
});

function makeApp(authenticated: boolean) {
  // Not connected to the DOM: connectedCallback (auth check, user info fetch)
  // never runs; handleRoute only touches history/state.
  const el = document.createElement("tinyiothub-app") as any;
  el.isAuthenticated = authenticated;
  return el;
}

describe("app router root path", () => {
  it("resolves / to home for authenticated users (no chat redirect)", () => {
    window.history.pushState({}, "", "/");
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("home");
    expect(window.location.pathname).toBe("/");
  });

  it("resolves / to home for anonymous users", () => {
    window.history.pushState({}, "", "/");
    const el = makeApp(false);
    el.handleRoute();
    expect(el.currentRoute).toBe("home");
  });

  it("still guards protected routes for anonymous users", () => {
    window.history.pushState({}, "", "/dashboard");
    const el = makeApp(false);
    el.handleRoute();
    expect(el.currentRoute).toBe("login");
  });
});

describe("app router · assistant hash routes", () => {
  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("maps #/assistant onto the existing chat view", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash = "#/assistant";
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("chat");
    expect(el.assistantRoute).toEqual({ view: "assistant" });
    expect(window.location.pathname).toBe("/dashboard");
  });

  it("maps a session deep link and its focus state onto the chat view", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash =
      "#/assistant/sessions/agent%3Aws%3Adefault%2Fs1?view=flow&device=dev%2F1&at=2026-10-27T10%3A00%3A00Z&event=event%3A2";
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("chat");
    expect(el.assistantRoute).toEqual({
      view: "assistant",
      sessionKey: "agent:ws:default/s1",
      focus: {
        view: "flow",
        device: "dev/1",
        at: "2026-10-27T10:00:00Z",
        event: "event:2",
      },
    });
  });

  it("still requires authentication", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash = "#/assistant";
    const el = makeApp(false);
    el.handleRoute();
    expect(el.currentRoute).toBe("login");
  });
});

describe("app router · legacy workbench redirects", () => {
  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("redirects every legacy Runtime and Harness deep link to #/assistant", () => {
    for (const hash of [
      "#/runtime",
      "#/runtime/new",
      "#/runtime/tasks/task%3A1?view=flow&device=dev%2F1&event=event%3A2",
      "#/harness",
      "#/harness#main-main%3A1",
      "#/harness/tasks",
      "#/harness/tasks/new",
      "#/harness/tasks/task%3A1?from=%23%2Fharness%23main-main%3A1",
      "#/harness/workflows/wf%3A1",
      "#/harness/supervisor",
    ]) {
      window.history.pushState({}, "", "/dashboard");
      window.location.hash = hash;
      const el = makeApp(true);
      el.handleRoute();
      expect(window.location.hash, hash).toBe("#/assistant");
      expect(el.currentRoute, hash).toBe("chat");
      // The legacy Task id is deliberately not reused as a session key.
      expect(el.assistantRoute, hash).toEqual({ view: "assistant" });
      expect(window.location.pathname, hash).toBe("/dashboard");
    }
  });

  it("still requires authentication", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash = "#/runtime";
    const el = makeApp(false);
    el.handleRoute();
    expect(el.currentRoute).toBe("login");
  });

  it("leaves unknown legacy hashes on the pathname router", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash = "#/harness/unknown";
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("dashboard");
    expect(window.location.hash).toBe("#/harness/unknown");
  });
});

describe("app navigation · assistant entry", () => {
  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  function renderNav(el: any) {
    const host = document.createElement("div");
    render(el.renderNav(), host);
    return host;
  }

  it("keeps the assistant item and removes the Harness/Runtime entries", () => {
    const el = makeApp(true);
    const nav = renderNav(el);
    const assistant = nav.querySelector('a[href="/chat"]') as HTMLAnchorElement;
    expect(assistant).not.toBeNull();
    expect(assistant.textContent).toContain("AI 助手");
    expect(nav.querySelector('a[href="#/harness"]')).toBeNull();
    expect(nav.querySelector('a[href="#/runtime"]')).toBeNull();
  });

  it("marks the assistant item active on the chat route", () => {
    const el = makeApp(true);
    el.currentRoute = "chat";
    const link = renderNav(el).querySelector('a[href="/chat"]');
    expect(link?.classList.contains("active")).toBe(true);
  });

  it("resolves NAV_GROUPS labels through t()", async () => {
    await i18n.setLocale("en");
    const el = makeApp(true);
    const nav = renderNav(el);
    expect(nav.querySelector('a[href="/chat"]')?.textContent).toContain("AI Assistant");
    expect(nav.querySelector(".nav-label__text")?.textContent).toBe("Things");

    el.currentRoute = "dashboard";
    expect(el.getPageTitle()).toBe("Overview");
    expect(el.getPageSubtitle()).toBe("Thing status, alarm overview, and system metrics");
  });
});

describe('app shell · 语义与反馈', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/');
    window.location.hash = '';
  });

  function renderShell(el: any) {
    const host = document.createElement('div');
    render(el.render(), host);
    return host;
  }

  it('渲染最前面有 skip link', () => {
    window.history.pushState({}, '', '/dashboard');
    const el = makeApp(true);
    el._ensureViewLoaded = () => {};
    el.handleRoute();
    const host = renderShell(el);
    const skip = host.querySelector('a.skip-link');
    expect(skip).not.toBeNull();
    expect(skip!.getAttribute('href')).toBe('#main-content');
    expect(host.firstElementChild).toBe(skip);
  });

  it('页面标题是 <h1>，导航当前项有 aria-current="page"', () => {
    window.history.pushState({}, '', '/dashboard');
    const el = makeApp(true);
    el._ensureViewLoaded = () => {};
    el.handleRoute();
    const host = renderShell(el);
    const title = host.querySelector('h1.page-title');
    expect(title).not.toBeNull();
    expect(title!.textContent).toContain('概览');

    const active = host.querySelector('a.nav-item.active');
    expect(active).not.toBeNull();
    expect(active!.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('a[href="/alarms"]')!.hasAttribute('aria-current')).toBe(false);
  });

  it('login / register / home 路由下也存在 <toast-container>', () => {
    for (const path of ['/login', '/register', '/home']) {
      window.history.pushState({}, '', path);
      const el = makeApp(false);
      el.handleRoute();
      const host = renderShell(el);
      expect(host.querySelector('toast-container'), path).not.toBeNull();
    }
  });

  it('用户菜单按钮有 aria-expanded，按 Esc 关闭并把焦点还给按钮', () => {
    const el = makeApp(true);
    el.currentRoute = 'dashboard';
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(el.renderTopbarInner(), host);

    const button = host.querySelector('.user-avatar-btn') as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');

    button.click();
    expect(el.userMenuOpen).toBe(true);
    render(el.renderTopbarInner(), host);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.user-dropdown')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(el.userMenuOpen).toBe(false);
    render(el.renderTopbarInner(), host);
    expect(host.querySelector('.user-dropdown')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('点击用户菜单外部关闭菜单', () => {
    const el = makeApp(true);
    el.currentRoute = 'dashboard';
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(el.renderTopbarInner(), host);

    const button = host.querySelector('.user-avatar-btn') as HTMLButtonElement;
    button.click();
    expect(el.userMenuOpen).toBe(true);

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(el.userMenuOpen).toBe(false);
  });

  it('navigate() 后焦点在 #main-content，且存在 aria-live="polite" 的路由播报区', async () => {
    window.history.pushState({}, '', '/dashboard');
    const el = makeApp(true);
    el._ensureViewLoaded = () => {};
    el.handleRoute();
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(el.render(), host);

    el.navigate('alarms');
    render(el.render(), host);
    // The element is never connected, so Lit never flushes its own update;
    // `navigate()` only needs one microtask to move focus.
    await Promise.resolve();

    const main = host.querySelector('#main-content') as HTMLElement;
    expect(main).not.toBeNull();
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(main);

    const announcer = host.querySelector('[aria-live="polite"]');
    expect(announcer).not.toBeNull();
    expect(announcer!.textContent).toContain('告警中心');
  });

  it('document lang 跟随 i18n locale，并在切换后同步', async () => {
    window.history.pushState({}, '', '/');
    const el = makeApp(false);
    el.connectedCallback();
    try {
      expect(document.documentElement.lang).toBe('zh-CN');

      await i18n.setLocale('en');
      expect(document.documentElement.lang).toBe('en');
    } finally {
      el.disconnectedCallback();
      await i18n.setLocale('zh-CN');
      document.documentElement.lang = 'zh-CN';
    }
  });
});

describe("app router · 已下线 AI 页面重定向", () => {
  afterEach(() => {
    window.history.pushState({}, "", "/");
    window.location.hash = "";
  });

  it("/dispositions 与 /ai-ops 都落到 AI 纪实", () => {
    window.history.pushState({}, "", "/dispositions");
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("story");
    expect(window.location.pathname).toBe("/story");
  });

  it("旧 run 深链 hash 落到 AI 纪实且不循环", () => {
    window.history.pushState({}, "", "/dashboard");
    window.location.hash = "#/dispositions/runs/run-9";
    const el = makeApp(true);
    el.handleRoute();
    expect(el.currentRoute).toBe("story");
    expect(window.location.pathname).toBe("/story");
  });

  it("未登录访问旧页面 → login", () => {
    window.history.pushState({}, "", "/dispositions");
    const el = makeApp(false);
    el.handleRoute();
    expect(el.currentRoute).toBe("login");
  });
});
