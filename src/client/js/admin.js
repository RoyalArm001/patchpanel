'use strict';
(function () {
  const root = document.getElementById('adminRoot');
  const dialog = document.getElementById('adminDialog');
  const toastEl = document.getElementById('adminToast');
  const logoutBtn = document.getElementById('adminLogoutBtn');
  const langBtn = document.getElementById('adminLangBtn');
  const themeBtn = document.getElementById('adminThemeBtn');

  const LABELS = {
    hy: {
      adminSubtitle: 'Ադմին պանել',
      backToApp: '← Հավելված',
      logout: 'Ելք',
      loginTitle: 'Մուտք Ադմին պանել',
      loginDesc: 'Միայն գլխավոր ադմինիստրատորի PIN կամ admin հաշվով։',
      tabPin: 'Admin PIN',
      tabAccount: 'Admin հաշիվ',
      pinLabel: 'Ադմինի PIN կոդ (8–12 թվանշան)',
      emailLabel: 'Էլ․ փոստ կամ մուտքանուն',
      passwordLabel: 'Գաղտնաբառ',
      signIn: 'Մուտք գործել',
      tabUsers: '👥 Օգտատերեր և ծավալ',
      tabGit: '🔄 Git ավտոմատ թարմացում',
      tabSecurity: '🛡 Անվտանգություն և Աուդիտ',
      kpiUsers: 'Գրանցված օգտատերեր',
      kpiNew7d: 'նոր վերջին 7 օրում',
      kpiDb: 'Ընդհանուր բազա (MB)',
      kpiPersonal: 'Անձնական օգտատերերի ծավալ',
      kpiShared: 'Թիմային նախագծեր',
      kpiBackups: 'Պահուստային պատճեններ',
      kpiPins: 'PIN կոդեր',
      searchPlaceholder: 'Որոնել անուն, էլ․ փոստ, մուտքանուն կամ հեռախոս…',
      filterAll: 'Բոլորը',
      filterNew: 'Նոր',
      filterAdmin: 'Ադմին',
      filterTeam: 'Թիմային',
      filterPersonal: 'Անձնական',
      filterDisabled: 'Անջատված',
      sortNewest: 'Ամենանոր',
      sortSize: 'Ամենամեծ MB',
      sortLogin: 'Վերջին մուտք',
      addUser: '＋ Նոր օգտատեր',
      refresh: '↻ Թարմացնել',
      colUser: 'Օգտատեր',
      colRole: 'Դեր / Կարգավիճակ',
      colStorage: 'Ֆայլի ծավալ (MB)',
      colDates: 'Գրանցում / Մուտք',
      colSessions: 'Սեսիաներ',
      colActions: 'Գործողություններ',
      badgeNew: 'ՆՈՐ',
      active: 'Ակտիվ',
      disabled: 'Անջատված',
      edit: 'Խմբագրել',
      resetPwd: 'Գաղտնաբառ',
      revokeSess: 'Ավարտել սեսիաները',
      sharedTitle: 'Թիմային նախագծերի ծավալ (MB)',
      noData: 'Գրառումներ չկան',
      gitTitle: 'Git ավտոմատ թարմացման համակարգ',
      checkUpdates: 'Ստուգել թարմացումները',
      deployNow: 'Թարմացնել և վերագործարկել հիմա',
      upToDate: 'Թարմ է',
      updateAvail: 'Հասանելի է թարմացում',
      cronTitle: '5-րոպե ավտոմատ թարմացում (Cron) + Ժամային Backup',
      cronInstall: 'Միացնել / Ստուգել Cron',
      webhookTitle: 'Ակնթարթային GitHub Push Webhook',
      webhookGen: 'Ստեղծել / Փոխել Secret',
      saveBranch: 'Պահպանել',
      copy: 'Պատճենել',
      copied: 'Պատճենված է',
      logsTitle: 'Վերջին թարմացման լոգեր',
      sessionsTitle: 'Ակտիվ սեսիաներ (բոլոր օգտատերեր)',
      auditTitle: 'Անվտանգության աուդիտի մատյան',
      revokeOne: 'Ավարտել',
      cancel: 'Չեղարկել',
      save: 'Պահպանել',
      notAdmin: 'Այս հաշիվը կամ PIN-ը չունի ադմինի իրավունք։'
    },
    en: {
      adminSubtitle: 'Admin Panel',
      backToApp: '← App',
      logout: 'Logout',
      loginTitle: 'Admin Panel Sign In',
      loginDesc: 'Use an Admin PIN or an administrator account.',
      tabPin: 'Admin PIN',
      tabAccount: 'Admin Account',
      pinLabel: 'Admin PIN (8–12 digits)',
      emailLabel: 'Email or username',
      passwordLabel: 'Password',
      signIn: 'Sign In',
      tabUsers: '👥 Users & Storage',
      tabGit: '🔄 Git Auto-Update',
      tabSecurity: '🛡 Security & Audit',
      kpiUsers: 'Registered Users',
      kpiNew7d: 'new in 7 days',
      kpiDb: 'Total Database (MB)',
      kpiPersonal: 'Personal Users Storage',
      kpiShared: 'Team Projects',
      kpiBackups: 'Automatic Backups',
      kpiPins: 'PIN Keys',
      searchPlaceholder: 'Search name, email, username or phone…',
      filterAll: 'All',
      filterNew: 'New',
      filterAdmin: 'Admin',
      filterTeam: 'Team',
      filterPersonal: 'Personal',
      filterDisabled: 'Disabled',
      sortNewest: 'Newest',
      sortSize: 'Largest MB',
      sortLogin: 'Last login',
      addUser: '＋ New User',
      refresh: '↻ Refresh',
      colUser: 'User',
      colRole: 'Role / Status',
      colStorage: 'Storage (MB)',
      colDates: 'Registered / Last Login',
      colSessions: 'Sessions',
      colActions: 'Actions',
      badgeNew: 'NEW',
      active: 'Active',
      disabled: 'Disabled',
      edit: 'Edit',
      resetPwd: 'Password',
      revokeSess: 'Revoke Sessions',
      sharedTitle: 'Shared Team Projects Storage (MB)',
      noData: 'No records',
      gitTitle: 'Git Auto-Update System',
      checkUpdates: 'Check for Updates',
      deployNow: 'Update & Restart Now',
      upToDate: 'Up to date',
      updateAvail: 'Update available',
      cronTitle: '5-Minute Cron Auto-Update + Hourly Backup',
      cronInstall: 'Enable / Verify Cron',
      webhookTitle: 'Instant GitHub Push Webhook',
      webhookGen: 'Generate / Rotate Secret',
      saveBranch: 'Save',
      copy: 'Copy',
      copied: 'Copied',
      logsTitle: 'Recent Deploy & Auto-Update Logs',
      sessionsTitle: 'Active Sessions (All Users)',
      auditTitle: 'Security Audit Log',
      revokeOne: 'Revoke',
      cancel: 'Cancel',
      save: 'Save',
      notAdmin: 'This account or PIN does not have administrator privileges.'
    },
    ru: {
      adminSubtitle: 'Админ-панель',
      backToApp: '← Приложение',
      logout: 'Выйти',
      loginTitle: 'Вход в Админ-панель',
      loginDesc: 'Только с Admin PIN или учётной записью администратора.',
      tabPin: 'Admin PIN',
      tabAccount: 'Admin аккаунт',
      pinLabel: 'PIN администратора (8–12 цифр)',
      emailLabel: 'Email или логин',
      passwordLabel: 'Пароль',
      signIn: 'Войти',
      tabUsers: '👥 Пользователи и объём',
      tabGit: '🔄 Автообновление Git',
      tabSecurity: '🛡 Безопасность и аудит',
      kpiUsers: 'Пользователей',
      kpiNew7d: 'новых за 7 дней',
      kpiDb: 'Размер БД (MB)',
      kpiPersonal: 'Объём личных проектов',
      kpiShared: 'Командные проекты',
      kpiBackups: 'Резервные копии',
      kpiPins: 'PIN-коды',
      searchPlaceholder: 'Поиск по имени, email, логину или телефону…',
      filterAll: 'Все',
      filterNew: 'Новые',
      filterAdmin: 'Админ',
      filterTeam: 'Команда',
      filterPersonal: 'Личные',
      filterDisabled: 'Отключённые',
      sortNewest: 'Новые',
      sortSize: 'По размеру MB',
      sortLogin: 'Последний вход',
      addUser: '＋ Новый пользователь',
      refresh: '↻ Обновить',
      colUser: 'Пользователь',
      colRole: 'Роль / Статус',
      colStorage: 'Объём (MB)',
      colDates: 'Регистрация / Вход',
      colSessions: 'Сессии',
      colActions: 'Действия',
      badgeNew: 'NEW',
      active: 'Активен',
      disabled: 'Отключён',
      edit: 'Изменить',
      resetPwd: 'Пароль',
      revokeSess: 'Сбросить сессии',
      sharedTitle: 'Объём командных проектов (MB)',
      noData: 'Нет записей',
      gitTitle: 'Система автообновления Git',
      checkUpdates: 'Проверить обновления',
      deployNow: 'Обновить и перезапустить',
      upToDate: 'Актуально',
      updateAvail: 'Доступно обновление',
      cronTitle: 'Автообновление Cron (5 мин) + Бэкап раз в час',
      cronInstall: 'Включить / Проверить Cron',
      webhookTitle: 'Мгновенный GitHub Push Webhook',
      webhookGen: 'Создать / Сменить Secret',
      saveBranch: 'Сохранить',
      copy: 'Копировать',
      copied: 'Скопировано',
      logsTitle: 'Логи обновлений',
      sessionsTitle: 'Активные сессии (все пользователи)',
      auditTitle: 'Журнал аудита безопасности',
      revokeOne: 'Завершить',
      cancel: 'Отмена',
      save: 'Сохранить',
      notAdmin: 'Этот аккаунт или PIN не имеет прав администратора.'
    }
  };

  let lang = localStorage.getItem('rackmap-lang') || 'hy';
  if (!LABELS[lang]) lang = 'hy';
  const t = key => (LABELS[lang] && LABELS[lang][key]) || LABELS.hy[key] || key;
  const esc = v =>
    String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let loginMode = 'pin';
  let activeTab = 'users';
  let userSearch = '';
  let userFilter = 'all';
  let userSort = 'newest';
  let overview = null;
  let gitStatus = null;
  let sessions = [];
  let auditRows = [];
  let lastWebhookSecret = '';
  let toastTimer = null;

  function applyStaticI18n() {
    langBtn.textContent = lang.toUpperCase();
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(el => {
      el.textContent = t(el.dataset.i18n);
    });
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 4000);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...opts,
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function fmtDate(val) {
    if (!val) return '—';
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  }

  function fmtMb(mb, bytes) {
    const n = Number(mb || 0);
    if (n > 0) return n.toFixed(2) + ' MB';
    const b = Number(bytes || 0);
    return b > 0 ? (b / 1024).toFixed(1) + ' KB' : '0.00 MB';
  }

  function renderLogin(errorMsg = '') {
    logoutBtn.hidden = true;
    root.innerHTML = `
      <section class="admin-login-card">
        <div class="admin-login-head">
          <img src="/icon-192.png" alt="Patch Panel" width="56" height="56">
          <h1>${esc(t('loginTitle'))}</h1>
          <p>${esc(t('loginDesc'))}</p>
        </div>
        <div class="login-tabs">
          <button type="button" class="btn ${loginMode === 'pin' ? 'primary' : ''}" data-lmode="pin">${esc(t('tabPin'))}</button>
          <button type="button" class="btn ${loginMode === 'account' ? 'primary' : ''}" data-lmode="account">${esc(t('tabAccount'))}</button>
        </div>
        <form id="adminLoginForm">
          ${
            loginMode === 'pin'
              ? `<div class="field"><label for="admPin">${esc(t('pinLabel'))}</label><input id="admPin" name="pin" type="password" required inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" autocomplete="off"></div>`
              : `<div class="field"><label for="admEmail">${esc(t('emailLabel'))}</label><input id="admEmail" name="email" type="text" required autocomplete="username"></div>
                 <div class="field"><label for="admPwd">${esc(t('passwordLabel'))}</label><input id="admPwd" name="password" type="password" required autocomplete="current-password"></div>`
          }
          <p id="adminLoginErr" class="form-error" role="alert">${esc(errorMsg)}</p>
          <button class="btn primary full" type="submit">${esc(t('signIn'))}</button>
        </form>
      </section>
    `;
    root.querySelectorAll('[data-lmode]').forEach(btn => {
      btn.onclick = () => {
        loginMode = btn.dataset.lmode;
        renderLogin();
      };
    });
    document.getElementById('adminLoginForm').onsubmit = async e => {
      e.preventDefault();
      const submit = e.target.querySelector('button[type=submit]');
      const errEl = document.getElementById('adminLoginErr');
      submit.disabled = true;
      errEl.textContent = '';
      try {
        const fd = new FormData(e.target);
        if (loginMode === 'pin') {
          await api('/api/auth/pin', { method: 'POST', body: JSON.stringify({ pin: String(fd.get('pin') || '').trim() }) });
        } else {
          await api('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email: String(fd.get('email') || '').trim(), password: String(fd.get('password') || '') })
          });
        }
        await api('/api/admin/session');
        await loadAll();
      } catch (err) {
        errEl.textContent = err.status === 403 ? t('notAdmin') : err.message;
      } finally {
        submit.disabled = false;
      }
    };
  }

  function filteredUsers() {
    const list = (overview?.users || []).filter(u => {
      if (userFilter === 'new' && !u.is_new) return false;
      if (userFilter === 'admin' && u.role !== 'admin') return false;
      if (userFilter === 'team' && !u.team_access && u.role !== 'admin') return false;
      if (userFilter === 'personal' && u.role !== 'personal') return false;
      if (userFilter === 'disabled' && u.is_active) return false;
      if (userSearch.trim()) {
        const q = userSearch.trim().toLowerCase();
        const hay = [u.email, u.username, u.full_name, u.phone, u.role].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (userSort === 'size') return b.total_bytes - a.total_bytes;
      if (userSort === 'login') return new Date(b.last_login_at || 0).getTime() - new Date(a.last_login_at || 0).getTime();
      return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
    });
    return list;
  }

  function renderUsersTab() {
    const s = overview?.summary || {};
    const st = overview?.storage || {};
    const ps = overview?.pinsSummary || {};
    const users = filteredUsers();
    const shared = overview?.sharedCompanies || [];

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <label>${esc(t('kpiUsers'))}</label>
          <strong>${s.totalUsers || 0}</strong>
          <small>+${s.newUsers7d || 0} ${esc(t('kpiNew7d'))} · ${ps.enabled || 0}/${ps.total || 0} ${esc(t('kpiPins'))}</small>
        </div>
        <div class="kpi-card">
          <label>${esc(t('kpiDb'))}</label>
          <strong>${Number(st.database_mb || 0).toFixed(2)} MB</strong>
          <small>${esc(t('kpiBackups'))}: ${Number(st.backups_mb || 0).toFixed(2)} MB</small>
        </div>
        <div class="kpi-card">
          <label>${esc(t('kpiPersonal'))}</label>
          <strong>${Number(st.personal_mb || 0).toFixed(2)} MB</strong>
          <small>${s.totalActiveSessions || 0} ${esc(t('colSessions').toLowerCase())}</small>
        </div>
        <div class="kpi-card">
          <label>${esc(t('kpiShared'))}</label>
          <strong>${Number(st.shared_mb || 0).toFixed(2)} MB</strong>
          <small>${s.sharedCompaniesCount || 0} projects · v${esc(overview?.appVersion || '')}</small>
        </div>
      </div>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('kpiUsers'))}</h2>
            <p class="card-sub">Max payload limit: ${Number(s.maxStateMB || 16).toFixed(0)} MB</p>
          </div>
          <div class="row-actions">
            <button type="button" class="btn" data-action="refresh-all">${esc(t('refresh'))}</button>
            <button type="button" class="btn primary" data-action="user-create">${esc(t('addUser'))}</button>
          </div>
        </div>
        <div class="toolbar">
          <input id="admUserSearch" type="search" value="${esc(userSearch)}" placeholder="${esc(t('searchPlaceholder'))}">
          <select id="admUserSort">
            <option value="newest" ${userSort === 'newest' ? 'selected' : ''}>${esc(t('sortNewest'))}</option>
            <option value="size" ${userSort === 'size' ? 'selected' : ''}>${esc(t('sortSize'))}</option>
            <option value="login" ${userSort === 'login' ? 'selected' : ''}>${esc(t('sortLogin'))}</option>
          </select>
          <div class="filter-pills">
            ${[
              ['all', 'filterAll'],
              ['new', 'filterNew'],
              ['admin', 'filterAdmin'],
              ['team', 'filterTeam'],
              ['personal', 'filterPersonal'],
              ['disabled', 'filterDisabled']
            ]
              .map(([k, lk]) => `<button type="button" class="btn small ${userFilter === k ? 'active' : ''}" data-filter="${k}">${esc(t(lk))}</button>`)
              .join('')}
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>${esc(t('colUser'))}</th>
                <th>${esc(t('colRole'))}</th>
                <th>${esc(t('colStorage'))}</th>
                <th>${esc(t('colDates'))}</th>
                <th>${esc(t('colSessions'))}</th>
                <th>${esc(t('colActions'))}</th>
              </tr>
            </thead>
            <tbody>
              ${
                users.length
                  ? users
                      .map(
                        u => `
                  <tr>
                    <td>
                      <strong>${esc(u.full_name || u.username || u.email)}</strong>
                      ${u.is_new ? `<span class="badge ok">${esc(t('badgeNew'))}</span>` : ''}
                      <span class="cell-muted">${esc(u.email)}${u.username ? ' · @' + esc(u.username) : ''}</span>
                      ${u.phone ? `<span class="cell-muted">${esc(u.phone)}</span>` : ''}
                    </td>
                    <td>
                      <span class="badge ${u.role === 'admin' ? 'warn' : 'info'}">${esc(u.role)}</span>
                      <span class="badge ${u.is_active ? 'ok' : 'danger'}">${esc(u.is_active ? t('active') : t('disabled'))}</span>
                      ${u.has_personal_pin ? '<span class="cell-muted">PIN recovery ✓</span>' : ''}
                    </td>
                    <td>
                      <strong>${esc(fmtMb(u.total_mb, u.total_bytes))}</strong>
                      <span class="cell-muted">${u.project_count} proj (${esc(fmtMb(u.projects_mb, u.projects_bytes))}) · ${u.history_count} rev (${esc(fmtMb(u.history_mb, u.history_bytes))})</span>
                    </td>
                    <td>
                      <span>${esc(fmtDate(u.created_at))}</span>
                      <span class="cell-muted">${esc(fmtDate(u.last_login_at))}</span>
                    </td>
                    <td>${u.active_sessions || 0}</td>
                    <td>
                      <div class="row-actions">
                        <button type="button" class="btn small" data-edit-user="${esc(u.id)}">${esc(t('edit'))}</button>
                        <button type="button" class="btn small" data-pwd-user="${esc(u.id)}">${esc(t('resetPwd'))}</button>
                        <button type="button" class="btn small danger" data-revoke-user="${esc(u.id)}">${esc(t('revokeSess'))}</button>
                      </div>
                    </td>
                  </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="6">${esc(t('noData'))}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h2>${esc(t('sharedTitle'))}</h2></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Project</th>
                <th>Floors / Rev</th>
                <th>Current MB</th>
                <th>History MB</th>
                <th>Total MB</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              ${
                shared.length
                  ? shared
                      .map(
                        c => `
                  <tr>
                    <td><strong>${esc(c.name)}</strong><span class="cell-muted mono">${esc(c.id)}</span></td>
                    <td>${c.floor_count} / rev ${c.revision} (${c.history_count} saved)</td>
                    <td>${esc(fmtMb(c.body_mb, c.body_bytes))}</td>
                    <td>${esc(fmtMb(c.history_mb, c.history_bytes))}</td>
                    <td><strong>${esc(fmtMb(c.total_mb, c.total_bytes))}</strong></td>
                    <td>${esc(fmtDate(c.updated_at))}</td>
                  </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="6">${esc(t('noData'))}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderGitTab() {
    const g = gitStatus || {};
    const statusBadge = g.updateAvailable
      ? `<span class="badge warn">${esc(t('updateAvail'))} (+${g.behindCount})</span>`
      : `<span class="badge ok">${esc(t('upToDate'))}</span>`;
    return `
      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('gitTitle'))} ${statusBadge}</h2>
            <p class="card-sub">${esc(g.latestTag || '')} · branch: <span class="mono">${esc(g.branch || g.targetBranch || 'main')}</span></p>
          </div>
          <div class="row-actions">
            <button type="button" class="btn" data-action="git-check">${esc(t('checkUpdates'))}</button>
            <button type="button" class="btn primary" data-action="git-update">${esc(t('deployNow'))}</button>
          </div>
        </div>
        <dl class="kv-list">
          <dt>Current Commit</dt><dd class="mono">${esc(g.commit || '—')} ${g.commitMessage ? '— ' + esc(g.commitMessage) : ''}</dd>
          <dt>Commit Date</dt><dd>${esc(fmtDate(g.commitDate))}</dd>
          <dt>Remote (origin/${esc(g.targetBranch || 'main')})</dt><dd class="mono">${esc(g.remoteCommit || '—')} (behind: ${g.behindCount || 0})</dd>
          <dt>Latest Tag</dt><dd class="mono">${esc(g.latestTag || '—')}</dd>
        </dl>
      </section>

      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2>${esc(t('cronTitle'))}</h2></div>
          <dl class="kv-list">
            <dt>Git Auto-Update (5m)</dt><dd><span class="badge ${g.cronAutoUpdate ? 'ok' : 'warn'}">${g.cronAutoUpdate ? 'ACTIVE' : 'NOT INSTALLED'}</span></dd>
            <dt>Hourly MySQL Backup</dt><dd><span class="badge ${g.cronBackup ? 'ok' : 'warn'}">${g.cronBackup ? 'ACTIVE' : 'NOT INSTALLED'}</span></dd>
          </dl>
          <button type="button" class="btn primary" data-action="git-cron">${esc(t('cronInstall'))}</button>
        </section>

        <section class="card">
          <div class="card-head">
            <h2>${esc(t('webhookTitle'))}</h2>
            <span class="badge ${g.webhookConfigured ? 'ok' : 'warn'}">${g.webhookConfigured ? 'CONFIGURED' : 'DISABLED'}</span>
          </div>
          <div class="field">
            <label>Webhook URL (GitHub → Settings → Webhooks)</label>
            <div class="row-actions">
              <input id="admWebhookUrl" class="mono" type="text" readonly value="${esc(g.webhookUrl || '')}">
              <button type="button" class="btn small" data-action="copy-webhook-url">${esc(t('copy'))}</button>
            </div>
          </div>
          <form id="admGitBranchForm" class="toolbar">
            <input name="branch" type="text" value="${esc(g.targetBranch || 'main')}" required>
            <button type="submit" class="btn">${esc(t('saveBranch'))}</button>
            <button type="button" class="btn primary" data-action="git-rotate-secret">${esc(t('webhookGen'))}</button>
          </form>
          ${
            lastWebhookSecret
              ? `<div class="secret-box"><strong>Secret (shown once — save in GitHub):</strong><div class="mono" style="margin:6px 0">${esc(lastWebhookSecret)}</div><button type="button" class="btn small" data-action="copy-webhook-secret">${esc(t('copy'))}</button></div>`
              : ''
          }
        </section>
      </div>

      <section class="card">
        <div class="card-head"><h2>${esc(t('logsTitle'))}</h2></div>
        <h3 style="font-size:13px;margin:8px 0 0">tmp/last-deploy.log</h3>
        <pre class="log-box">${esc(g.lastDeployLog || '—')}</pre>
        <h3 style="font-size:13px;margin:14px 0 0">tmp/autoupdate.log</h3>
        <pre class="log-box">${esc(g.autoUpdateLog || '—')}</pre>
      </section>
    `;
  }

  function renderSecurityTab() {
    return `
      <section class="card">
        <div class="card-head">
          <h2>${esc(t('sessionsTitle'))}</h2>
          <button type="button" class="btn" data-action="refresh-all">${esc(t('refresh'))}</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Space</th>
                <th>IP</th>
                <th>Device / Browser</th>
                <th>Last Seen</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${
                sessions.length
                  ? sessions
                      .map(
                        s => `
                  <tr>
                    <td><strong>${esc(s.full_name || s.email)}</strong><span class="cell-muted">${esc(s.email)} (${esc(s.role)})</span></td>
                    <td><span class="badge info">${esc(s.namespace)}</span></td>
                    <td class="mono">${esc(s.ip || '—')}</td>
                    <td><span class="cell-muted">${esc((s.user_agent || '—').slice(0, 80))}</span></td>
                    <td>${esc(fmtDate(s.last_seen_at))}</td>
                    <td><button type="button" class="btn small danger" data-revoke-session="${esc(s.id)}">${esc(t('revokeOne'))}</button></td>
                  </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="6">${esc(t('noData'))}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h2>${esc(t('auditTitle'))}</h2></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Date</th><th>Actor</th><th>IP</th><th>Action</th><th>Target</th></tr>
            </thead>
            <tbody>
              ${
                auditRows.length
                  ? auditRows
                      .slice(0, 100)
                      .map(
                        r => `
                  <tr>
                    <td>${esc(fmtDate(r.created_at))}</td>
                    <td class="mono">${esc(r.actor)}</td>
                    <td class="mono">${esc(r.ip || '—')}</td>
                    <td><span class="badge info">${esc(r.action)}</span></td>
                    <td class="mono">${esc(r.target || '—')}</td>
                  </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5">${esc(t('noData'))}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderDashboard() {
    logoutBtn.hidden = false;
    root.innerHTML = `
      <nav class="admin-tabs">
        <button type="button" class="btn ${activeTab === 'users' ? 'primary' : ''}" data-tab="users">${esc(t('tabUsers'))}</button>
        <button type="button" class="btn ${activeTab === 'git' ? 'primary' : ''}" data-tab="git">${esc(t('tabGit'))}</button>
        <button type="button" class="btn ${activeTab === 'security' ? 'primary' : ''}" data-tab="security">${esc(t('tabSecurity'))}</button>
      </nav>
      ${activeTab === 'users' ? renderUsersTab() : activeTab === 'git' ? renderGitTab() : renderSecurityTab()}
    `;

    root.querySelectorAll('[data-tab]').forEach(btn => {
      btn.onclick = () => {
        activeTab = btn.dataset.tab;
        renderDashboard();
      };
    });

    const searchEl = document.getElementById('admUserSearch');
    if (searchEl) {
      searchEl.oninput = () => {
        userSearch = searchEl.value;
        const pos = searchEl.selectionStart;
        renderDashboard();
        const next = document.getElementById('admUserSearch');
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      };
    }
    const sortEl = document.getElementById('admUserSort');
    if (sortEl) {
      sortEl.onchange = () => {
        userSort = sortEl.value;
        renderDashboard();
      };
    }
    root.querySelectorAll('[data-filter]').forEach(btn => {
      btn.onclick = () => {
        userFilter = btn.dataset.filter;
        renderDashboard();
      };
    });

    root.querySelectorAll('[data-action]').forEach(btn => {
      btn.onclick = () => handleAction(btn.dataset.action, btn);
    });
    root.querySelectorAll('[data-edit-user]').forEach(btn => {
      btn.onclick = () => openEditUserModal(btn.dataset.editUser);
    });
    root.querySelectorAll('[data-pwd-user]').forEach(btn => {
      btn.onclick = () => openPasswordModal(btn.dataset.pwdUser);
    });
    root.querySelectorAll('[data-revoke-user]').forEach(btn => {
      btn.onclick = async () => {
        try {
          const res = await api('/api/admin/users/sessions', { method: 'DELETE', body: JSON.stringify({ userId: btn.dataset.revokeUser }) });
          showToast(`Revoked ${res.revoked || 0} sessions`);
          await loadAll();
        } catch (err) {
          showToast(err.message);
        }
      };
    });
    root.querySelectorAll('[data-revoke-session]').forEach(btn => {
      btn.onclick = async () => {
        try {
          await api('/api/admin/users/sessions', { method: 'DELETE', body: JSON.stringify({ sessionId: btn.dataset.revokeSession }) });
          showToast('Session revoked');
          await loadAll();
        } catch (err) {
          showToast(err.message);
        }
      };
    });

    const branchForm = document.getElementById('admGitBranchForm');
    if (branchForm) {
      branchForm.onsubmit = async e => {
        e.preventDefault();
        try {
          const fd = new FormData(e.target);
          await api('/api/admin/git/settings', { method: 'PUT', body: JSON.stringify({ branch: String(fd.get('branch') || '').trim() }) });
          showToast('Branch saved');
          gitStatus = await api('/api/admin/git/status');
          renderDashboard();
        } catch (err) {
          showToast(err.message);
        }
      };
    }
  }

  async function handleAction(action, btn) {
    try {
      if (action === 'refresh-all') {
        await loadAll();
        showToast('Updated');
      } else if (action === 'user-create') {
        openCreateUserModal();
      } else if (action === 'git-check') {
        btn.disabled = true;
        gitStatus = await api('/api/admin/git/check', { method: 'POST', body: '{}' });
        renderDashboard();
        showToast(gitStatus.updateAvailable ? t('updateAvail') : t('upToDate'));
      } else if (action === 'git-update') {
        btn.disabled = true;
        await api('/api/admin/git/update', { method: 'POST', body: '{}' });
        showToast('Update queued — server will reload shortly');
        setTimeout(() => loadAll(), 4000);
      } else if (action === 'git-cron') {
        btn.disabled = true;
        await api('/api/admin/git/cron', { method: 'POST', body: '{}' });
        gitStatus = await api('/api/admin/git/status');
        renderDashboard();
        showToast('Cron jobs verified');
      } else if (action === 'git-rotate-secret') {
        btn.disabled = true;
        const res = await api('/api/admin/git/webhook-secret', { method: 'POST', body: '{}' });
        lastWebhookSecret = res.secret;
        gitStatus = await api('/api/admin/git/status');
        renderDashboard();
        showToast('New webhook secret generated');
      } else if (action === 'copy-webhook-url') {
        await navigator.clipboard.writeText(gitStatus?.webhookUrl || '');
        showToast(t('copied'));
      } else if (action === 'copy-webhook-secret') {
        await navigator.clipboard.writeText(lastWebhookSecret);
        showToast(t('copied'));
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function openModal(title, bodyHtml, onSubmit) {
    dialog.innerHTML = `
      <h3>${esc(title)}</h3>
      <form id="admModalForm">
        ${bodyHtml}
        <p id="admModalErr" class="form-error"></p>
        <div class="dialog-actions">
          <button type="button" class="btn" id="admModalCancel">${esc(t('cancel'))}</button>
          <button type="submit" class="btn primary">${esc(t('save'))}</button>
        </div>
      </form>
    `;
    dialog.showModal();
    document.getElementById('admModalCancel').onclick = () => dialog.close();
    document.getElementById('admModalForm').onsubmit = async e => {
      e.preventDefault();
      const errEl = document.getElementById('admModalErr');
      errEl.textContent = '';
      try {
        await onSubmit(new FormData(e.target));
        dialog.close();
        await loadAll();
      } catch (err) {
        errEl.textContent = err.message;
      }
    };
  }

  function openCreateUserModal() {
    openModal(
      t('addUser'),
      `
        <div class="field"><label>Email</label><input name="email" type="email" required></div>
        <div class="field"><label>Username</label><input name="username" type="text" pattern="[A-Za-z0-9._-]{3,40}"></div>
        <div class="field"><label>Full Name</label><input name="fullName" type="text"></div>
        <div class="field"><label>Phone</label><input name="phone" type="text"></div>
        <div class="field"><label>Role</label><select name="role"><option value="personal">personal</option><option value="viewer">viewer</option><option value="editor">editor</option><option value="admin">admin</option></select></div>
        <div class="field"><label><input type="checkbox" name="teamAccess" style="width:auto;margin-right:6px">Team workspace access</label></div>
        <div class="field"><label>Password (min 12 chars)</label><input name="password" type="password" required minlength="12"></div>
      `,
      async fd => {
        await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            email: fd.get('email'),
            username: fd.get('username'),
            fullName: fd.get('fullName'),
            phone: fd.get('phone'),
            role: fd.get('role'),
            teamAccess: fd.get('teamAccess') === 'on',
            password: fd.get('password')
          })
        });
        showToast('User created');
      }
    );
  }

  function openEditUserModal(userId) {
    const u = (overview?.users || []).find(x => x.id === userId);
    if (!u) return;
    openModal(
      `${t('edit')}: ${u.email}`,
      `
        <div class="field"><label>Full Name</label><input name="fullName" type="text" value="${esc(u.full_name)}"></div>
        <div class="field"><label>Phone</label><input name="phone" type="text" value="${esc(u.phone)}"></div>
        <div class="field"><label>Role</label><select name="role">
          ${['personal', 'viewer', 'editor', 'admin'].map(r => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
        </select></div>
        <div class="field"><label><input type="checkbox" name="teamAccess" ${u.team_access ? 'checked' : ''} style="width:auto;margin-right:6px">Team workspace access</label></div>
        <div class="field"><label><input type="checkbox" name="isActive" ${u.is_active ? 'checked' : ''} style="width:auto;margin-right:6px">${esc(t('active'))}</label></div>
      `,
      async fd => {
        await api('/api/admin/users', {
          method: 'PUT',
          body: JSON.stringify({
            id: u.id,
            fullName: fd.get('fullName'),
            phone: fd.get('phone'),
            role: fd.get('role'),
            teamAccess: fd.get('teamAccess') === 'on',
            isActive: fd.get('isActive') === 'on'
          })
        });
        showToast('User updated');
      }
    );
  }

  function openPasswordModal(userId) {
    const u = (overview?.users || []).find(x => x.id === userId);
    if (!u) return;
    openModal(
      `${t('resetPwd')}: ${u.email}`,
      `<div class="field"><label>New Password (min 12 chars)</label><input name="password" type="password" required minlength="12"></div>`,
      async fd => {
        await api('/api/admin/users/password', {
          method: 'POST',
          body: JSON.stringify({ id: u.id, password: fd.get('password') })
        });
        showToast('Password updated & sessions revoked');
      }
    );
  }

  async function loadAll() {
    const [ov, gs, sess, aud] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/git/status').catch(() => ({})),
      api('/api/admin/sessions').catch(() => []),
      api('/api/audit').catch(() => [])
    ]);
    overview = ov;
    gitStatus = gs;
    sessions = Array.isArray(sess) ? sess : [];
    auditRows = Array.isArray(aud) ? aud : [];
    renderDashboard();
  }

  langBtn.onclick = () => {
    lang = lang === 'hy' ? 'en' : lang === 'en' ? 'ru' : 'hy';
    try { localStorage.setItem('rackmap-lang', lang); } catch {}
    applyStaticI18n();
    if (overview) renderDashboard();
    else renderLogin();
  };

  themeBtn.onclick = () => {
    const cur = document.documentElement.dataset.theme;
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('rackmap-theme', next); } catch {}
  };

  logoutBtn.onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {}
    overview = null;
    renderLogin();
  };

  async function boot() {
    applyStaticI18n();
    try {
      await api('/api/admin/session');
      await loadAll();
    } catch (err) {
      renderLogin(err.status === 403 ? t('notAdmin') : '');
    }
  }

  boot();
})();
