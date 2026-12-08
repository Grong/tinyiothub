/**
 * 模态框外壳（Task 3.0）：焦点进入 / Esc 关闭 / Tab 圈禁 / 背景 inert / 焦点归还。
 *
 * 只用原生 DOM API，不依赖 Lit 生命周期：视图把 overlay 渲染进 DOM 之后调用
 * `attachModalShell(overlay, options)`，在关闭路径上调用返回的 `detach()`。
 *
 * `inert` 同时写属性与 attribute：jsdom 没有 `HTMLElement.prototype.inert`，
 * 只写属性会让 `el.hasAttribute('inert')` 断言落空；浏览器里两者等价。
 * 真正的 Tab 圈禁始终手写实现（inert 不被支持时的兜底）。
 */
export interface ModalShellOptions {
  label: string; // aria-label
  onClose: () => void;
  closeOnBackdrop?: boolean; // 默认 false（与 confirm-modal 一致）
  initialFocus?: 'first' | HTMLElement | 'none'; // 默认 'first'
}

const FOCUSABLE_SELECTOR =
  'a[href], button, textarea, input:not([type="hidden"]), select, [tabindex]:not([tabindex="-1"])';

function isFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  if (el.hasAttribute('hidden') || el.closest('[hidden]') !== null) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return style?.display !== 'none' && style?.visibility !== 'hidden';
}

function focusablesIn(overlay: HTMLElement): HTMLElement[] {
  return Array.from(overlay.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

function isInert(el: HTMLElement): boolean {
  return el.inert === true || el.hasAttribute('inert');
}

function setInert(el: HTMLElement, value: boolean): void {
  el.inert = value;
  if (value) {
    el.setAttribute('inert', '');
  } else {
    el.removeAttribute('inert');
  }
}

/** 全局反馈宿主不能 inert：否则弹层内的失败 toast 既不播报也点不掉。 */
function isToastHost(el: HTMLElement): boolean {
  return (
    el.tagName.toLowerCase() === 'toast-container' ||
    el.id === 'toast-container' ||
    el.classList.contains('toast-container')
  );
}

/** overlay 自身及其祖先链之外的所有元素（背景），逐层取兄弟节点。 */
function backgroundElements(overlay: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  const body = overlay.ownerDocument.body;
  let node: HTMLElement | null = overlay;
  while (node) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) break;
    for (const child of Array.from(parent.children)) {
      if (child !== node && !isToastHost(child as HTMLElement)) result.push(child as HTMLElement);
    }
    if (parent === body) break;
    node = parent;
  }
  return result;
}

/** 同一 overlay 只允许一层外壳：重复 attach 先卸旧层，避免监听叠加与重复 inert。 */
const attachedShells = new WeakMap<HTMLElement, () => void>();

export function attachModalShell(overlay: HTMLElement, options: ModalShellOptions): () => void {
  const doc = overlay.ownerDocument;
  const win = doc.defaultView;
  attachedShells.get(overlay)?.();
  const previouslyFocused = doc.activeElement as HTMLElement | null;

  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', options.label);

  const inerted = backgroundElements(overlay).filter((el) => !isInert(el));
  for (const el of inerted) setInert(el, true);

  const handled = new WeakSet<Event>();
  const onKeydown = (event: Event) => {
    if (handled.has(event)) return;
    handled.add(event);

    const e = event as KeyboardEvent;
    if (e.key === 'Escape') {
      e.preventDefault();
      options.onClose();
      return;
    }
    if (e.key !== 'Tab') return;

    const focusables = focusablesIn(overlay);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = doc.activeElement as HTMLElement | null;

    if (!active || !overlay.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey) {
      if (active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onClick = (event: Event) => {
    if (options.closeOnBackdrop && event.target === overlay) options.onClose();
  };

  // document 捕获阶段覆盖 overlay 内任意后代（含 bubbles: false 的派发），
  // window 兜住直接派发到 window 的事件；WeakSet 保证同一事件只处理一次。
  doc.addEventListener('keydown', onKeydown, true);
  win?.addEventListener('keydown', onKeydown, true);
  overlay.addEventListener('click', onClick);

  const initial = options.initialFocus ?? 'first';
  if (initial === 'first') {
    focusablesIn(overlay)[0]?.focus();
  } else if (initial !== 'none') {
    initial.focus();
  }

  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    if (attachedShells.get(overlay) === detach) attachedShells.delete(overlay);
    doc.removeEventListener('keydown', onKeydown, true);
    win?.removeEventListener('keydown', onKeydown, true);
    overlay.removeEventListener('click', onClick);
    for (const el of inerted) setInert(el, false);
    if (previouslyFocused && doc.contains(previouslyFocused)) {
      previouslyFocused.focus();
    }
  };
  attachedShells.set(overlay, detach);
  return detach;
}
