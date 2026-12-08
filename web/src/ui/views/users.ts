import { LitElement, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { userApi } from "../../api/users.js";
import type { User, CreateUserRequest } from "../../types/index.js";
import { success, error as toastError } from "../components/toast.js";
import { attachModalShell } from '../shared/modal-shell.js';
import './confirm-modal.js';

const SEARCH_DEBOUNCE_MS = 250;

@customElement("view-users")
export class UsersView extends LitElement {
  @state() initialLoading = true;
  @state() refreshing = false;
  @state() listError: string | null = null;
  @state() users: User[] = [];
  @state() searchKeyword = "";
  @state() page = 1;
  @state() pageSize = 20;
  @state() totalPages = 0;
  @state() totalCount = 0;

  @state() showModal = false;
  @state() editingUser: User | null = null;
  @state() saving = false;
  @state() formName = "";
  @state() formUsername = "";
  @state() formPassword = "";
  @state() formEmail = "";
  @state() formPhone = "";
  @state() formRole = "";

  @state() showPasswordModal = false;
  @state() passwordUser: User | null = null;
  @state() newPwOld = "";
  @state() newPwNew = "";

  @state() confirmOpen = false;
  @state() confirmLoading = false;
  private pendingConfirm: { kind: 'toggle' | 'delete'; user: User } | null = null;

  private shells: Partial<Record<'user' | 'password', () => void>> = {};
  private searchTimer: number | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.loadData();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = null;
    this.detachShell('user');
    this.detachShell('password');
  }

  updated(changedProperties: Map<string, unknown>) {
    super.updated(changedProperties);
    if (changedProperties.has('showModal')) {
      if (this.showModal) this.attachShell('user');
      else this.detachShell('user');
    }
    if (changedProperties.has('showPasswordModal')) {
      if (this.showPasswordModal) this.attachShell('password');
      else this.detachShell('password');
    }
  }

  private attachShell(which: 'user' | 'password') {
    const overlay = this.querySelector<HTMLElement>(`.modal-overlay[data-modal="${which}"]`);
    if (!overlay) return;
    const label = which === 'user' ? (this.editingUser ? '编辑用户' : '新建用户') : '修改密码';
    const onClose = which === 'user' ? () => this.closeModal() : () => this.closePasswordModal();
    this.detachShell(which);
    this.shells[which] = attachModalShell(overlay, { label, onClose });
  }

  private detachShell(which: 'user' | 'password') {
    this.shells[which]?.();
    delete this.shells[which];
  }

  async loadData() {
    if (!this.initialLoading) this.refreshing = true;
    this.listError = null;
    try {
      const res = await userApi.getUsers({ page: this.page, pageSize: this.pageSize });
      const data = res.result;
      if (data) {
        this.users = data.data || [];
        this.totalPages = data.pagination?.totalPages || 1;
        this.totalCount = data.pagination?.totalCount || this.users.length;
      }
    } catch (err: any) {
      this.listError = err.message || "加载用户列表失败";
    } finally {
      this.initialLoading = false;
      this.refreshing = false;
    }
  }

  goToPage(p: number) {
    this.page = p;
    this.loadData();
  }

  private onSearchInput = (e: Event) => {
    this.searchKeyword = (e.target as HTMLInputElement).value;
    this.page = 1;
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      void this.loadData();
    }, SEARCH_DEBOUNCE_MS);
  };

  private clearSearch = () => {
    this.searchKeyword = '';
    this.page = 1;
    void this.loadData();
  };

  get filteredUsers(): User[] {
    if (!this.searchKeyword) return this.users;
    const kw = this.searchKeyword.toLowerCase();
    return this.users.filter(u =>
      (u.displayName || u.id).toLowerCase().includes(kw) ||
      (u.email || "").toLowerCase().includes(kw) ||
      (u.phone || "").toLowerCase().includes(kw)
    );
  }

  openCreate() {
    this.editingUser = null;
    this.formName = "";
    this.formUsername = "";
    this.formPassword = "";
    this.formEmail = "";
    this.formPhone = "";
    this.formRole = "";
    this.showModal = true;
  }

  openEdit(u: User) {
    this.editingUser = u;
    this.formName = u.displayName || "";
    this.formUsername = "";
    this.formPassword = "";
    this.formEmail = u.email || "";
    this.formPhone = u.phone || "";
    this.formRole = "";
    this.showModal = true;
  }

  closeModal() {
    this.detachShell('user');
    this.showModal = false;
    this.editingUser = null;
  }

  async saveForm() {
    if (!this.formName.trim()) return;
    this.saving = true;
    try {
      if (this.editingUser) {
        await userApi.updateUser(this.editingUser.id, {
          name: this.formName,
          email: this.formEmail || undefined,
          phone: this.formPhone || undefined,
        });
        success("用户已更新");
      } else {
        if (!this.formUsername.trim() || !this.formPassword.trim()) {
          toastError("用户名和密码不能为空");
          this.saving = false;
          return;
        }
        const payload: CreateUserRequest = {
          name: this.formName,
          username: this.formUsername,
          password: this.formPassword,
          email: this.formEmail || undefined,
          phone: this.formPhone || undefined,
          role: this.formRole || undefined,
        };
        await userApi.createUser(payload);
        success("用户已创建");
      }
      this.closeModal();
      await this.loadData();
    } catch (err: any) {
      toastError(err.message || "操作失败");
    } finally {
      this.saving = false;
    }
  }

  askToggleDisable(u: User) {
    this.pendingConfirm = { kind: 'toggle', user: u };
    this.confirmOpen = true;
  }

  askDeleteUser(u: User) {
    this.pendingConfirm = { kind: 'delete', user: u };
    this.confirmOpen = true;
  }

  closeConfirm() {
    this.confirmOpen = false;
    this.pendingConfirm = null;
  }

  private onCancelConfirm = () => {
    this.closeConfirm();
  };

  private onConfirm = async () => {
    const pending = this.pendingConfirm;
    if (!pending || this.confirmLoading) return;
    this.confirmLoading = true;
    try {
      if (pending.kind === 'delete') {
        await userApi.deleteUser(pending.user.id);
        success('用户已删除');
      } else {
        const action = pending.user.isDisabled ? '启用' : '禁用';
        await userApi.updateUser(pending.user.id, { isDisabled: !pending.user.isDisabled });
        success(`用户已${action}`);
      }
      this.closeConfirm();
      await this.loadData();
    } catch (err: any) {
      toastError(err.message || '操作失败');
    } finally {
      this.confirmLoading = false;
    }
  };

  openChangePassword(u: User) {
    this.passwordUser = u;
    this.newPwOld = "";
    this.newPwNew = "";
    this.showPasswordModal = true;
  }

  closePasswordModal() {
    this.detachShell('password');
    this.showPasswordModal = false;
    this.passwordUser = null;
  }

  async savePassword() {
    if (!this.newPwNew.trim()) return;
    this.saving = true;
    try {
      await userApi.changePassword(this.passwordUser!.id, {
        oldPassword: this.newPwOld,
        newPassword: this.newPwNew,
      });
      success("密码已修改");
      this.closePasswordModal();
    } catch (err: any) {
      toastError(err.message || "修改密码失败");
    } finally {
      this.saving = false;
    }
  }

  render() {
    return html`
      <div class="users-toolbar" style="display: flex; gap: 12px; margin-bottom: 16px; align-items: center;">
        <input
          type="text"
          placeholder="搜索用户名、邮箱、手机..."
          .value=${this.searchKeyword}
          @input=${this.onSearchInput}
          style="flex: 1; max-width: 300px;"
        />
        <button class="btn btn--primary" @click=${this.openCreate}>新建用户</button>
      </div>
      ${this.renderBody()}
      ${this.totalPages > 1 ? html`
        <div class="pagination">
          <button class="btn btn--ghost btn--sm" ?disabled=${this.page <= 1} @click=${() => this.goToPage(this.page - 1)}>上一页</button>
          <span class="pagination-info">第 ${this.page} / ${this.totalPages} 页，共 ${this.totalCount} 条</span>
          <button class="btn btn--ghost btn--sm" ?disabled=${this.page >= this.totalPages} @click=${() => this.goToPage(this.page + 1)}>下一页</button>
        </div>
      ` : ""}
      ${this.showModal ? this.renderModal() : nothing}
      ${this.showPasswordModal ? this.renderPasswordModal() : nothing}
      ${this.renderConfirmModal()}
    `;
  }

  private renderBody() {
    if (this.initialLoading) {
      return html`
        <div class="card" style="display: flex; align-items: center; justify-content: center; padding: 60px;">
          <span class="loading-spinner"></span>
          <span style="margin-left: 8px; color: var(--muted);">加载中...</span>
        </div>
      `;
    }

    const errorBar = this.listError
      ? html`
          <div class="state-error" role="alert">
            <span class="state-error__message">${this.listError}</span>
            <button class="btn btn--ghost btn--sm state-error__retry" @click=${() => this.loadData()}>
              重试
            </button>
          </div>
        `
      : nothing;

    return html`
      ${this.refreshing
        ? html`<div class="state-refreshing" role="progressbar" aria-label="刷新中"></div>`
        : nothing}
      ${errorBar}
      ${this.listError && this.users.length === 0 ? nothing : this.renderTable()}
    `;
  }

  private renderTable() {
    const rows = this.filteredUsers;
    if (rows.length === 0) {
      return this.searchKeyword
        ? html`
            <div class="state-empty state-empty--filtered">
              <div class="state-empty__desc">没有匹配「${this.searchKeyword}」的用户</div>
              <button class="btn btn--ghost btn--sm state-empty__action" @click=${this.clearSearch}>
                清除筛选
              </button>
            </div>
          `
        : html`
            <div class="state-empty">
              <div class="state-empty__title">暂无用户</div>
              <div class="state-empty__desc">还没有任何用户，先建一个吧</div>
              <button class="btn btn--primary btn--sm state-empty__action" @click=${this.openCreate}>
                新建用户
              </button>
            </div>
          `;
    }

    return html`
      <div class="card" style="overflow: hidden;">
        <table style="width: 100%; border-collapse: collapse;">
          <caption class="sr-only">用户列表</caption>
          <thead>
            <tr style="border-bottom: 1px solid var(--border);">
              <th scope="col" style="padding: 12px 16px; text-align: left; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">用户</th>
              <th scope="col" style="padding: 12px 16px; text-align: left; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">邮箱</th>
              <th scope="col" style="padding: 12px 16px; text-align: left; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">手机</th>
              <th scope="col" style="padding: 12px 16px; text-align: left; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">状态</th>
              <th scope="col" style="padding: 12px 16px; text-align: left; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">最后登录</th>
              <th scope="col" style="padding: 12px 16px; text-align: right; font-size: var(--text-sm); color: var(--muted); font-weight: 500;">操作</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(u => html`
                <tr style="border-bottom: 1px solid var(--border);">
                  <td style="padding: 12px 16px;">
                    <div style="display: flex; align-items: center; gap: 10px;">
                      <span style="width: 32px; height: 32px; border-radius: 50%; background: var(--accent-subtle, var(--primary)); color: var(--accent, #fff); display: flex; align-items: center; justify-content: center; font-size: var(--text-base); font-weight: 600;">
                        ${(u.displayName || u.id).charAt(0).toUpperCase()}
                      </span>
                      <div>
                        <div style="font-weight: 500;">${u.displayName || u.id}</div>
                        <div style="font-size: var(--text-xs); color: var(--muted);">${u.id}</div>
                      </div>
                    </div>
                  </td>
                  <td style="padding: 12px 16px; font-size: var(--text-sm);">${u.email || "-"}</td>
                  <td style="padding: 12px 16px; font-size: var(--text-sm);">${u.phone || "-"}</td>
                  <td style="padding: 12px 16px;">
                    <span style="display: inline-flex; align-items: center; gap: 6px; font-size: var(--text-sm);">
                      <span style="width: 8px; height: 8px; border-radius: 50%; background: ${u.isDisabled ? 'var(--muted)' : 'var(--success)'};"></span>
                      ${u.isDisabled ? "已禁用" : "正常"}
                    </span>
                  </td>
                  <td style="padding: 12px 16px; font-size: var(--text-sm); color: var(--muted);">${u.dateLastLogon?.slice(0, 16) || "-"}</td>
                  <td style="padding: 12px 16px; text-align: right;">
                    <button class="btn btn--ghost btn--sm" style="font-size: var(--text-xs);" @click=${() => this.openEdit(u)}>编辑</button>
                    <button class="btn btn--ghost btn--sm" style="font-size: var(--text-xs);" @click=${() => this.openChangePassword(u)}>改密</button>
                    <button class="btn btn--ghost btn--sm" style="font-size: var(--text-xs);" @click=${() => this.askToggleDisable(u)}>
                      ${u.isDisabled ? "启用" : "禁用"}
                    </button>
                    <button class="btn btn--ghost btn--sm" style="font-size: var(--text-xs); color: var(--danger);" @click=${() => this.askDeleteUser(u)}>删除</button>
                  </td>
                </tr>
              `)}
          </tbody>
        </table>
      </div>
    `;
  }

  renderConfirmModal() {
    const pending = this.pendingConfirm;
    const name = pending ? pending.user.displayName || pending.user.id : '';
    const actionName = !pending
      ? ''
      : pending.kind === 'delete'
        ? `删除用户「${name}」（不可撤销）`
        : `${pending.user.isDisabled ? '启用' : '禁用'}用户「${name}」`;
    const danger = pending?.kind === 'delete' || (pending?.kind === 'toggle' && !pending.user.isDisabled);
    return html`
      <confirm-modal
        .open=${this.confirmOpen}
        .actionName=${actionName}
        .danger=${danger}
        .loading=${this.confirmLoading}
        @confirm=${this.onConfirm}
        @cancel=${this.onCancelConfirm}
      ></confirm-modal>
    `;
  }


  renderModal() {
    return html`
      <div class="modal-overlay" data-modal="user" role="dialog" aria-modal="true" aria-label=${this.editingUser ? "编辑用户" : "新建用户"}>
        <div class="modal">
          <div class="modal-header">${this.editingUser ? "编辑用户" : "新建用户"}</div>
          <div class="modal-body">
            <div class="field">
              <span>名称</span>
              <input type="text" placeholder="用户名称" .value=${this.formName} @input=${(e: any) => { this.formName = e.target.value; }} />
            </div>
            ${!this.editingUser ? html`
              <div class="field" style="margin-top: 12px;">
                <span>用户名（登录账号）</span>
                <input type="text" placeholder="登录用户名" .value=${this.formUsername} @input=${(e: any) => { this.formUsername = e.target.value; }} />
              </div>
              <div class="field" style="margin-top: 12px;">
                <span>密码</span>
                <input type="password" placeholder="登录密码" .value=${this.formPassword} @input=${(e: any) => { this.formPassword = e.target.value; }} />
              </div>
            ` : nothing}
            <div class="field" style="margin-top: 12px;">
              <span>邮箱</span>
              <input type="email" placeholder="可选" .value=${this.formEmail} @input=${(e: any) => { this.formEmail = e.target.value; }} />
            </div>
            <div class="field" style="margin-top: 12px;">
              <span>手机号</span>
              <input type="text" placeholder="可选" .value=${this.formPhone} @input=${(e: any) => { this.formPhone = e.target.value; }} />
            </div>
            ${!this.editingUser ? html`
              <div class="field" style="margin-top: 12px;">
                <span>角色</span>
                <input type="text" placeholder="如 admin, operator" .value=${this.formRole} @input=${(e: any) => { this.formRole = e.target.value; }} />
              </div>
            ` : nothing}
          </div>
          <div class="modal-footer">
            <button class="btn btn--ghost" @click=${this.closeModal}>取消</button>
            <button class="btn btn--primary" ?disabled=${this.saving || !this.formName.trim()} @click=${this.saveForm}>
              ${this.saving ? "保存中..." : "保存"}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  renderPasswordModal() {
    return html`
      <div class="modal-overlay" data-modal="password" role="dialog" aria-modal="true" aria-label="修改密码">
        <div class="modal">
          <div class="modal-header">修改密码 — ${this.passwordUser?.displayName || this.passwordUser?.id}</div>
          <div class="modal-body">
            <div class="field">
              <span>旧密码</span>
              <input type="password" placeholder="输入旧密码" .value=${this.newPwOld} @input=${(e: any) => { this.newPwOld = e.target.value; }} />
            </div>
            <div class="field" style="margin-top: 12px;">
              <span>新密码</span>
              <input type="password" placeholder="输入新密码" .value=${this.newPwNew} @input=${(e: any) => { this.newPwNew = e.target.value; }} />
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn--ghost" @click=${this.closePasswordModal}>取消</button>
            <button class="btn btn--primary" ?disabled=${this.saving || !this.newPwNew.trim()} @click=${this.savePassword}>
              ${this.saving ? "保存中..." : "修改密码"}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}
