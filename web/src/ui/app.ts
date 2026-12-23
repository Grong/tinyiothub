import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { ApiClient, getAuthToken } from '../api/client.js';
import { loadSettings, saveSettings, type UiSettings } from './storage.js';
import { startThemeTransition, type ThemeTransitionContext } from './theme-transition.js';
import { resolveTheme, type ThemeMode, type ResolvedTheme } from './theme.js';
import { applyRouteSeo } from './seo.js';
import './components/theme-toggle.js';
import './components/toast.js';
import { error as toastError } from './components/toast.js';
import { thingCache } from '../stores/thing-cache.js';
import { i18n, t } from '../i18n/index.js';
import {
  legacyWorkbenchRedirect,
  parseAssistantHash,
  type AssistantHashState,
} from './views/assistant-url-state.js';

// Public / first-screen views — eagerly loaded
import './views/login.js';
import './views/register.js';
import './views/home.js';

// Lazy view loaders — each returns a Promise that resolves once the
// custom element is registered.
function viewTag(route: string): string {
  return `view-${route}`;
}

const lazyViews: Record<string, () => Promise<void>> = {
  dashboard: () => import('./views/dashboard.js').then(() => {}),
  things: () => import('./views/things.js').then(() => {}),
  alarms: () => import('./views/alarms.js').then(() => {}),
  tickets: () => import('./views/tickets.js').then(() => {}),
  events: () => import('./views/events.js').then(() => {}),
  monitoring: () => import('./views/monitoring.js').then(() => {}),
  users: () => import('./views/users.js').then(() => {}),
  settings: () => import('./views/settings.js').then(() => {}),
  chat: () => import('./views/chat.js').then(() => {}),
  agents: () => import('./views/agents.js').then(() => {}),
  cron: () => import('./views/cron.js').then(() => {}),
  terms: () => import('./views/terms.js').then(() => {}),
  privacy: () => import('./views/privacy.js').then(() => {}),
  marketplace: () => import('./views/marketplace.js').then(() => {}),
  'driver-health': () => import('./views/driver-health.js').then(() => {}),
  'memory-dashboard': () => import('./views/memory-dashboard.js').then(() => {}),
  workspace: () => import('./views/workspace.js').then(() => {}),
  story: () => import('./views/story.js').then(() => {}),
  'story-map': () => import('./views/story-map.js').then(() => {}),
};

interface NavItem {
  route: string;
  /** `t()` key; resolved at render time so a locale switch re-renders the nav. */
  labelKey: string;
  icon: string;
  adminOnly?: boolean;
}

interface NavGroup {
  labelKey?: string;
  items: NavItem[];
}

/** Shell-level a11y styles that must not leak into `src/styles/**` (Task 3.4). */
const SHELL_ACCESSIBILITY_STYLES = `
  .skip-link {
    position: absolute;
    top: calc(-1 * var(--space-9));
    left: var(--space-2);
    z-index: var(--z-tooltip);
    padding: var(--space-2) var(--space-4);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--card);
    color: var(--text-strong);
    font-size: var(--text-sm);
    text-decoration: none;
    box-shadow: var(--shadow-lg);
  }

  .skip-link:focus {
    top: var(--space-2);
  }
`;

const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      {
        route: 'workspace',
        labelKey: 'shell.navItems.workspace',
        icon: 'M3 3h18v18H3V3zm4 4v10h5V7H7zm7 0v6h4V7h-4z',
      },
      {
        route: 'dashboard',
        labelKey: 'shell.navItems.dashboard',
        icon: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
      },
    ],
  },
  {
    labelKey: 'shell.navGroups.things',
    items: [
      {
        route: 'things',
        labelKey: 'shell.navItems.things',
        icon: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z',
      },
      {
        route: 'marketplace',
        labelKey: 'shell.navItems.marketplace',
        icon: 'M3 3h18v18H3V3zm4 4v10h4V7H7zm6 0v10h4V7h-4z',
      },
    ],
  },
  {
    labelKey: 'shell.navGroups.monitor',
    items: [
      {
        route: 'alarms',
        labelKey: 'shell.navItems.alarms',
        icon: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
      },
      {
        route: 'tickets',
        labelKey: 'shell.navItems.tickets',
        icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2',
      },
      {
        route: 'events',
        labelKey: 'shell.navItems.events',
        icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      },
      {
        route: 'monitoring',
        labelKey: 'shell.navItems.monitoring',
        icon: 'M18 20V10M12 20V4M6 20v-6',
      },
      {
        route: 'driver-health',
        labelKey: 'shell.navItems.driverHealth',
        icon: 'M22 12h-4l-3 9L9 3l-3 9H2',
      },
      {
        route: 'cron',
        labelKey: 'shell.navItems.cron',
        icon: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm1-8h4v2H11V6h2z',
      },
    ],
  },
  {
    labelKey: 'shell.navGroups.intelligence',
    items: [
      {
        route: 'agents',
        labelKey: 'shell.navItems.agents',
        icon: 'M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z',
      },
      {
        route: 'memory-dashboard',
        labelKey: 'shell.navItems.memoryDashboard',
        icon: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 4v8h16V8H4zm3 2h4v4H7v-4zm6 0h4v2h-4v-2z',
      },
      {
        route: 'story',
        labelKey: 'shell.navItems.story',
        icon: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12zm11 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      },
      {
        route: 'story-map',
        labelKey: 'shell.navItems.storyMap',
        icon: 'M4 6h16M4 12h10M4 18h6',
      },
      {
        route: 'chat',
        labelKey: 'shell.navItems.chat',
        icon: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
      },
    ],
  },
  {
    labelKey: 'shell.navGroups.system',
    items: [
      {
        route: 'users',
        labelKey: 'shell.navItems.users',
        icon: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
        adminOnly: true,
      },
      {
        route: 'settings',
        labelKey: 'shell.navItems.settings',
        icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
      },
    ],
  },
];

/** Page header copy lives in `locales/*.ts`; keep route → key here. */
const PAGE_TITLE_KEYS: Record<string, string> = {
  dashboard: 'shell.pages.dashboard.title',
  devices: 'shell.pages.devices.title',
  things: 'shell.pages.things.title',
  alarms: 'shell.pages.alarms.title',
  tickets: 'shell.pages.tickets.title',
  events: 'shell.pages.events.title',
  monitoring: 'shell.pages.monitoring.title',
  users: 'shell.pages.users.title',
  settings: 'shell.pages.settings.title',
  marketplace: 'shell.pages.marketplace.title',
  'driver-health': 'shell.pages.driverHealth.title',
  chat: 'shell.pages.chat.title',
  story: 'shell.pages.story.title',
  'story-map': 'shell.pages.storyMap.title',
  agents: 'shell.pages.agents.title',
  cron: 'shell.pages.cron.title',
  'memory-dashboard': 'shell.pages.memoryDashboard.title',
  workspace: 'shell.pages.workspace.title',
};

const PAGE_SUBTITLE_KEYS: Record<string, string> = {
  dashboard: 'shell.pages.dashboard.subtitle',
  devices: 'shell.pages.devices.subtitle',
  things: 'shell.pages.things.subtitle',
  alarms: 'shell.pages.alarms.subtitle',
  tickets: 'shell.pages.tickets.subtitle',
  events: 'shell.pages.events.subtitle',
  monitoring: 'shell.pages.monitoring.subtitle',
  users: 'shell.pages.users.subtitle',
  settings: 'shell.pages.settings.subtitle',
  marketplace: 'shell.pages.marketplace.subtitle',
  'driver-health': 'shell.pages.driverHealth.subtitle',
  chat: 'shell.pages.chat.subtitle',
  story: 'shell.pages.story.subtitle',
  'story-map': 'shell.pages.storyMap.subtitle',
  agents: 'shell.pages.agents.subtitle',
  cron: 'shell.pages.cron.subtitle',
  'memory-dashboard': 'shell.pages.memoryDashboard.subtitle',
  workspace: 'shell.pages.workspace.subtitle',
};

@customElement('tinyiothub-app')
export class TinyIoTHubApp extends LitElement {
  @state() settings: UiSettings = loadSettings();
  @state() currentRoute = 'login';
  @state() isAuthenticated = false;
  @state() navCollapsed = false;
  @state() theme: ThemeMode = this.settings.theme ?? 'system';
  @state() resolvedTheme: ResolvedTheme = 'dark';
  @state() userMenuOpen = false;
  @state() userName = '';
  @state() userAvatar = 'U';
  @state() userRole = '';
  @state() loadingRoute: string | null = null;
  @state() loadError: string | null = null;
  /** Screen-reader announcement for the route that just became active. */
  @state() routeAnnouncement = '';
  /** Canonical `#/assistant` hash state (session key + timeline focus). */
  @state() assistantRoute: AssistantHashState | null = null;
  /** `/things/:id` 的物 id；null = 物列表（驱动 `<view-things>` 的 URL 状态） */
  @state() private thingsRouteId: string | null = null;

  private loadSeq = 0;
  private themeMediaQuery: MediaQueryList | null = null;
  private themeChangeHandler = () => {
    if (this.theme === 'system') {
      this.updateResolvedTheme();
      this.applyTheme();
    }
  };
  private boundHandleRoute = () => this.handleRoute();
  private handleAuthError = () => this.logout();
  private unsubscribeLocale: (() => void) | null = null;
  private handleLocaleChange = () => {
    document.documentElement.lang = i18n.getLocale();
    this.syncSeo();
    this.requestUpdate();
  };
  /** Element that opened the user menu; Esc returns focus to it. */
  private menuTrigger: HTMLElement | null = null;

  private handleDocumentKeydown = (event: KeyboardEvent) => {
    if (!this.userMenuOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeUserMenu(true);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(
      this.querySelectorAll<HTMLElement>('.user-dropdown [role="menuitem"]'),
    );
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === 'ArrowDown'
        ? (current + 1) % items.length
        : current <= 0
          ? items.length - 1
          : current - 1;
    items[next]?.focus();
  };

  private handleDocumentClick = (event: MouseEvent) => {
    if (!this.userMenuOpen) return;
    const insideMenu = event
      .composedPath()
      .some((node) => node instanceof Element && node.classList.contains('user-menu-container'));
    if (!insideMenu) this.closeUserMenu();
  };

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    document.documentElement.lang = i18n.getLocale();
    this.unsubscribeLocale = i18n.subscribe(this.handleLocaleChange);
    this.loadTheme();
    this.checkAuth();
    this.setupRouter();
    window.addEventListener('auth-error', this.handleAuthError);
    if (this.isAuthenticated) {
      this.loadUserInfo();
    }
    // Notify skeleton screen that app has bootstrapped
    requestAnimationFrame(() => {
      document.documentElement.dispatchEvent(new CustomEvent('app-ready'));
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubscribeLocale?.();
    this.unsubscribeLocale = null;
    window.removeEventListener('popstate', this.boundHandleRoute);
    window.removeEventListener('hashchange', this.boundHandleRoute);
    window.removeEventListener('auth-error', this.handleAuthError);
    this.detachUserMenuListeners();
    if (this.themeMediaQuery) {
      this.themeMediaQuery.removeEventListener('change', this.themeChangeHandler);
    }
  }

  // --- Theme ---

  loadTheme() {
    this.theme = this.settings.theme ?? 'system';
    this.updateResolvedTheme();
    this.applyTheme();
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      this.themeMediaQuery.addEventListener('change', this.themeChangeHandler);
    }
  }

  updateResolvedTheme() {
    this.resolvedTheme = resolveTheme(this.theme);
  }

  applyTheme() {
    if (this.resolvedTheme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  handleThemeChange(event: CustomEvent) {
    const { theme, event: mouseEvent } = event.detail;
    this.setTheme(theme, mouseEvent);
  }

  setTheme(nextTheme: ThemeMode, mouseEvent?: MouseEvent) {
    if (this.theme === nextTheme) return;
    const apply = () => {
      this.theme = nextTheme;
      this.settings = { ...this.settings, theme: nextTheme };
      saveSettings(this.settings);
      this.updateResolvedTheme();
      this.applyTheme();
    };
    const context: ThemeTransitionContext = {};
    if (mouseEvent?.clientX != null && mouseEvent?.clientY != null) {
      context.pointerClientX = mouseEvent.clientX;
      context.pointerClientY = mouseEvent.clientY;
    }
    startThemeTransition({ nextTheme, applyTheme: apply, context, currentTheme: this.theme });
  }

  // --- Auth ---

  checkAuth() {
    const token = getAuthToken();
    this.isAuthenticated = !!token;
  }

  async loadUserInfo() {
    try {
      const res = await ApiClient.get<any>('/users/me');
      const user = res.result;
      if (user) {
        this.userName = user.name || user.username || '用户';
        this.userAvatar = this.userName.charAt(0).toUpperCase();
        this.userRole = user.role || '';
      }
    } catch {
      // ignore
    }
  }

  logout() {
    sessionStorage.removeItem('auth-token');
    localStorage.removeItem('auth-token');
    thingCache.clearCache();
    this.isAuthenticated = false;
    toastError('登录已过期，请重新登录');
    this.navigate('login');
  }

  // --- Router ---

  setupRouter() {
    window.addEventListener('popstate', this.boundHandleRoute);
    window.addEventListener('hashchange', this.boundHandleRoute);
    this.handleRoute();
  }

  handleRoute() {
    // Canonical assistant hash routes own the chat shell:
    // #/assistant and #/assistant/sessions/{encoded_session_key}.
    const assistantState = parseAssistantHash(window.location.hash);
    if (assistantState) {
      if (!this.isAuthenticated) {
        this.navigate('login');
        return;
      }
      this.assistantRoute = assistantState;
      this.currentRoute = 'chat';
      this.syncSeo();
      this._ensureViewLoaded('chat');
      return;
    }

    // One-version compatibility: retired Runtime/Harness deep links redirect
    // once to #/assistant. A legacy Task id has no stable Task→Session
    // mapping, so it is intentionally dropped rather than used as a session key.
    const legacyTarget = legacyWorkbenchRedirect(window.location.hash);
    if (legacyTarget) {
      if (!this.isAuthenticated) {
        this.navigate('login');
        return;
      }
      window.history.replaceState({}, '', legacyTarget);
      this.handleRoute();
      return;
    }
    this.assistantRoute = null;

    // ai-ops / dispositions 页面已下线：旧书签（含 run 详情深链）落 AI 纪实。
    const legacyAiUi = window.location.hash.match(/^#\/(?:ai-ops|dispositions)(?:\/.*)?$/);
    if (legacyAiUi) {
      if (!this.isAuthenticated) {
        this.navigate('login');
        return;
      }
      this.navigate('story');
      return;
    }

    const path = window.location.pathname.slice(1) || '';

    // ai-ops / dispositions 页面已下线：旧路径重定向到 AI 纪实。
    if (path === 'ai-ops' || path === 'dispositions') {
      this.navigate('story');
      return;
    }

    // Redirect old /devices routes to /things
    if (path === 'devices') {
      this.navigate('things');
      return;
    }
    if (path.startsWith('devices/')) {
      const rest = path.slice('devices/'.length);
      this.navigate(`things/${rest}`);
      return;
    }

    // Handle /things and /things/:id — single view handles list + detail internally
    if (path === 'things' || path.startsWith('things/')) {
      if (!this.isAuthenticated) {
        this.navigate('login');
        return;
      }
      this.thingsRouteId = path.startsWith('things/')
        ? decodeURIComponent(path.slice('things/'.length).split('/')[0] || '') || null
        : null;
      this.currentRoute = path;
      this.syncSeo();
      this._ensureViewLoaded('things');
      return;
    }

    this.currentRoute = path || 'home';
    this.syncSeo();

    const publicRoutes = ['login', 'register', 'home', 'terms', 'privacy', ''];
    if (!publicRoutes.includes(path) && !this.isAuthenticated) {
      this.navigate('login');
      return;
    }

    this._ensureViewLoaded(this.currentRoute);
  }

  /** Keep title/description/canonical in sync with the resolved route. */
  private syncSeo() {
    applyRouteSeo(window.location.pathname, this.getPageTitle() || undefined);
  }

  /** Lazy-load the view module for the given route if needed. */
  private _ensureViewLoaded(route: string) {
    const base = route;
    const loader = lazyViews[base];
    if (!loader) return;
    const tag = viewTag(base);
    if (customElements.get(tag)) return; // already registered
    this.loadError = null;
    this.loadingRoute = base;
    const seq = ++this.loadSeq;
    loader()
      .then(() => {
        if (this.loadSeq === seq) {
          this.loadingRoute = null;
        }
      })
      .catch((err) => {
        if (this.loadSeq === seq) {
          this.loadingRoute = null;
          this.loadError = `加载页面失败: ${base}`;
          console.error(`Lazy load failed for ${base}:`, err);
        }
      });
  }

  navigate(route: string) {
    window.history.pushState({}, '', `/${route}`);
    this.handleRoute();
    this.routeAnnouncement = this.getPageTitle();
    queueMicrotask(() => {
      document.getElementById('main-content')?.focus();
    });
  }

  toggleUserMenu(event: Event) {
    this.userMenuOpen = !this.userMenuOpen;
    if (this.userMenuOpen) {
      this.menuTrigger =
        event.currentTarget instanceof HTMLElement ? event.currentTarget : this.menuTrigger;
      document.addEventListener('keydown', this.handleDocumentKeydown);
      document.addEventListener('click', this.handleDocumentClick);
    } else {
      this.detachUserMenuListeners();
    }
  }

  closeUserMenu(restoreFocus = false) {
    this.userMenuOpen = false;
    this.detachUserMenuListeners();
    if (restoreFocus) this.menuTrigger?.focus();
  }

  private detachUserMenuListeners() {
    document.removeEventListener('keydown', this.handleDocumentKeydown);
    document.removeEventListener('click', this.handleDocumentClick);
  }

  getPageTitle(): string {
    // Handle /things/:id (detail page)
    if (this.currentRoute.startsWith('things/')) return t('shell.pages.thingDetail.title');
    const key = PAGE_TITLE_KEYS[this.currentRoute];
    return key ? t(key) : '';
  }

  getPageSubtitle(): string {
    if (this.currentRoute.startsWith('things/')) return t('shell.pages.thingDetail.subtitle');
    const key = PAGE_SUBTITLE_KEYS[this.currentRoute];
    return key ? t(key) : '';
  }

  // --- Render ---

  render() {
    // Login & Home — no shell, but still need a toast host
    if (this.currentRoute === 'login') {
      return html`<view-login></view-login>
        <toast-container></toast-container>`;
    }

    if (this.currentRoute === 'register') {
      return html`<view-register></view-register>
        <toast-container></toast-container>`;
    }

    if (this.currentRoute === 'home') {
      return html`<view-home></view-home>
        <toast-container></toast-container>`;
    }

    if (this.currentRoute === 'terms') {
      return html`<view-terms></view-terms>
        <toast-container></toast-container>`;
    }

    if (this.currentRoute === 'privacy') {
      return html`<view-privacy></view-privacy>
        <toast-container></toast-container>`;
    }

    // All other routes require auth
    if (!this.isAuthenticated) {
      return html`<view-login></view-login>
        <toast-container></toast-container>`;
    }

    return html`
      <a class="skip-link" href="#main-content">跳到主要内容</a>
      <style>
        ${SHELL_ACCESSIBILITY_STYLES}
      </style>
      <div class="sr-only" aria-live="polite" aria-atomic="true">${this.routeAnnouncement}</div>
      <div class="shell">
        <div class="topbar" role="banner">${this.renderTopbarInner()}</div>
        <nav
          class="nav ${this.navCollapsed ? 'nav--collapsed' : ''}"
          aria-label="主导航"
          role="navigation"
        >
          ${this.renderNav()}
        </nav>
        <div
          class="content ${this.currentRoute === 'workspace'
            ? 'content--workspace'
            : this.currentRoute === 'chat'
              ? 'content--chat'
              : this.currentRoute === 'story'
                ? 'content--story'
                : this.currentRoute === 'story-map'
                  ? 'content--story-map'
                  : ''}"
          role="main"
          id="main-content"
          tabindex="-1"
        >
          ${this.currentRoute.startsWith('things/') ||
          this.currentRoute === 'chat' ||
          this.currentRoute === 'story' ||
          this.currentRoute === 'story-map' ||
          this.currentRoute === 'workspace'
            ? nothing
            : html`
                <section class="content-header">
                  <div>
                    <h1 class="page-title">${this.getPageTitle()}</h1>
                    <div class="page-sub">${this.getPageSubtitle()}</div>
                  </div>
                </section>
              `}
          ${this.renderPage()}
        </div>
      </div>
      <toast-container></toast-container>
    `;
  }

  renderTopbarInner() {
    return html`
      <div class="topbar-left">
        <a
          href="/"
          class="brand"
          @click=${(e: Event) => {
            e.preventDefault();
            this.navigate('home');
          }}
          style="cursor: pointer; text-decoration: none;"
        >
          <img
            src="/logo.svg"
            alt="TinyIoTHub"
            style="width: 36px; height: 36px;"
            onerror="this.style.display='none'"
          />
          <div class="brand-text">
            <div class="brand-title">TinyIoTHub</div>
          </div>
        </a>
      </div>
      <div class="topbar-right">
        <theme-toggle .theme=${this.theme} @theme-change=${this.handleThemeChange}></theme-toggle>
        <div class="user-menu-container">
          <button
            class="user-avatar-btn"
            @click=${(e: Event) => this.toggleUserMenu(e)}
            aria-label="用户菜单"
            aria-haspopup="menu"
            aria-expanded=${this.userMenuOpen ? 'true' : 'false'}
          >
            <span class="user-avatar">${this.userAvatar}</span>
          </button>
          ${this.userMenuOpen
            ? html`
                <div class="user-dropdown">
                  <div class="user-dropdown-header">
                    <span class="user-avatar user-avatar--lg">${this.userAvatar}</span>
                    <div class="user-info">
                      <div class="user-name">${this.userName || '用户'}</div>
                    </div>
                  </div>
                  <div class="user-dropdown-divider"></div>
                  <div role="menu" aria-label="用户菜单">
                    <button
                      role="menuitem"
                      @click=${() => {
                        this.navigate('dashboard');
                        this.closeUserMenu();
                      }}
                      class="user-dropdown-item"
                    >
                      概览
                    </button>
                    <button
                      role="menuitem"
                      @click=${() => {
                        this.navigate('settings');
                        this.closeUserMenu();
                      }}
                      class="user-dropdown-item"
                    >
                      系统设置
                    </button>
                    <button
                      role="menuitem"
                      @click=${() => {
                        this.logout();
                        this.closeUserMenu();
                      }}
                      class="user-dropdown-item user-dropdown-item--danger"
                    >
                      退出登录
                    </button>
                  </div>
                </div>
              `
            : ''}
        </div>
      </div>
    `;
  }

  renderNav() {
    return html`
      ${NAV_GROUPS.map((group) => {
        const visibleItems = group.items.filter((item) => !item.adminOnly || this.userRole === 'admin');
        if (visibleItems.length === 0) return '';
        return html`
          <div class="nav-group">
            ${group.labelKey
              ? html`
                  <div class="nav-label nav-label--static">
                    <span class="nav-label__text">${t(group.labelKey)}</span>
                  </div>
                `
              : ''}
            <div class="nav-group__items">
              ${visibleItems.map((item) => {
                const active =
                  this.currentRoute === item.route ||
                  (item.route === 'things' &&
                    (this.currentRoute === 'things' ||
                      this.currentRoute.startsWith('things/')));
                return html`
                  <a
                    href=${`/${item.route}`}
                    class="nav-item ${active ? 'active' : ''}"
                    aria-current=${active ? 'page' : nothing}
                    @click=${(e: Event) => {
                      e.preventDefault();
                      this.navigate(item.route);
                    }}
                  >
                    <span class="nav-item__icon">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="${item.icon}"></path>
                      </svg>
                    </span>
                    <span class="nav-item__text">${t(item.labelKey)}</span>
                  </a>
                `;
              })}
            </div>
          </div>
        `;
      })}
    `;
  }

  renderPage() {
    const route = this.currentRoute;
    // Eager views — always available
    if (route === 'login') return html`<view-login></view-login>`;
    if (route === 'register') return html`<view-register></view-register>`;
    if (route === 'home') return html`<view-home></view-home>`;

    const base = route.startsWith('things/') ? 'things' : route;
    const tag = viewTag(base);
    const isReady = !!customElements.get(tag);
    const isLoading = this.loadingRoute === base;

    if (!isReady && isLoading) {
      return this._renderLoading();
    }

    // All lazy views use the same tag pattern
    if (base === 'dashboard') return html`<view-dashboard></view-dashboard>`;
    if (base === 'things')
      return html`<view-things .routeThingId=${this.thingsRouteId}></view-things>`;
    if (base === 'alarms') return html`<view-alarms></view-alarms>`;
    if (base === 'tickets') return html`<view-tickets></view-tickets>`;
    if (base === 'events') return html`<view-events></view-events>`;
    if (base === 'monitoring') return html`<view-monitoring></view-monitoring>`;
    if (base === 'users') return html`<view-users></view-users>`;
    if (base === 'settings') return html`<view-settings></view-settings>`;
    if (base === 'chat')
      return html`<view-chat
        .initialSessionKey=${this.assistantRoute?.sessionKey ?? ''}
      ></view-chat>`;
    if (base === 'story') return html`<view-story></view-story>`;
    if (base === 'story-map') return html`<view-story-map></view-story-map>`;
    if (base === 'agents') return html`<view-agents></view-agents>`;
    if (base === 'cron') return html`<view-cron></view-cron>`;
    if (base === 'marketplace') return html`<view-marketplace></view-marketplace>`;
    if (base === 'driver-health') return html`<view-driver-health></view-driver-health>`;
    if (base === 'memory-dashboard') return html`<view-memory-dashboard></view-memory-dashboard>`;
    if (base === 'workspace') return html`<view-workspace></view-workspace>`;
    return html`<div style="padding: 40px; text-align: center; color: var(--muted);">
      页面不存在
    </div>`;
  }

  private _renderLoading() {
    if (this.loadError) {
      return html`
        <div
          role="alert"
          style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:60vh;color:var(--muted);font-size:var(--text-base);gap:12px"
        >
          <div style="color:var(--error)">${this.loadError}</div>
          <button
            class="btn btn--primary btn--sm"
            @click=${() => this._ensureViewLoaded(this.currentRoute)}
          >
            重试
          </button>
        </div>
      `;
    }
    return html`
      <div
        role="status"
        style="display:flex;align-items:center;justify-content:center;height:60vh;color:var(--muted);font-size:var(--text-base)"
      >
        <span
          style="width:16px;height:16px;border:2px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:spin 1s linear infinite;display:inline-block;margin-right:8px"
        ></span>
        加载中…
      </div>
    `;
  }
}
