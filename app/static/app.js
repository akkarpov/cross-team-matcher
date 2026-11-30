(() => {
  'use strict';
  const config = JSON.parse(document.getElementById('app-config').textContent);
  const node = Number(config.nodeRegion),
    user = config.user || {},
    roles = user.roles || [];
  const view = document.getElementById('view'),
    dialog = document.getElementById('action-dialog');
  const state = {
    data: null,
    catalog: [],
    employees: [],
    projects: [],
    items: new Map(),
    sequence: 0,
    filter: '',
    mode: 'ALL',
    page: 1,
    listPage: 1,
  };
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const has = (...allowed) => allowed.some((role) => roles.includes(role));
  const manager = () => node !== 0 && has('MANAGER');
  const editor = () => node !== 0 && has('EDITOR');
  const own = (item) => Number(item.owner_region ?? item.employee_region ?? node) === node;
  const canEditEmployee = (employee) => own(employee) && editor();
  const items = (data) => (Array.isArray(data) ? data : data?.items || []);
  const num = (value) => Number(value || 0).toLocaleString('ru-RU');
  const short = (value) => (value ? String(value).slice(0, 8) : '-');
  const regionName = (value) => (Number(value) === 0 ? 'Центр' : `Регион ${Number(value) || '-'}`);
  const regionBadge = (value) =>
    `<span class="badge ${Number(value) === node ? 'badge-copper' : 'badge-neutral'}">${Number(value) === 0 ? 'C' : 'R' + esc(value ?? '-')}</span>`;
  const date = (value) => {
    if (!value) return '-';
    const result = new Date(String(value).length === 10 ? value + 'T12:00:00' : value);
    return Number.isNaN(result.getTime())
      ? '-'
      : result.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  const datetime = (value) => {
    if (!value) return 'Время не указано';
    const result = new Date(value);
    return Number.isNaN(result.getTime())
      ? 'Время не указано'
      : result.toLocaleString('ru-RU', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
  };
  const period = (item) => `${date(item.date_from)} - ${date(item.date_to)}`;
  const inputDate = (value) => (value ? String(value).slice(0, 10) : '');
  const localISO = (value) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  const experience = (value) => {
    const months = Number(value || 0);
    return months < 12
      ? `${months} мес.`
      : `${Math.floor(months / 12)} г.${months % 12 ? ' ' + (months % 12) + ' мес.' : ''}`;
  };
  const initials = (text) =>
    (
      String(text || '?')
        .trim()
        .split(/\s+/)
        .map((s) => s[0])
        .slice(0, 2)
        .join('') || '?'
    ).toUpperCase();
  const avatar = (name, index = 0, large = false) =>
    `<span class="avatar color-${index % 5}${large ? ' avatar-large' : ''}">${esc(initials(name))}</span>`;
  const nameOf = (item) =>
    item.nickname ||
    item.employee_nickname ||
    item.employee_name ||
    item.full_name ||
    short(item.employee_id);
  const projectName = (item) =>
    item.project_name || item.name || `Проект ${short(item.project_id)}`;
  const titleOf = (item) => item.position_title || item.title || 'Позиция в проекте';
  const statusNames = {
    INACTIVE: 'Неактивен',
    DRAFT: 'Черновик',
    FORMING: 'Сбор команды',
    READY: 'Команда готова',
    ACTIVE: 'Активен',
    COMPLETED: 'Завершен',
    CANCELLED: 'Отменен',
    CANCELLING: 'Отменяется',
    PENDING: 'Ожидает ответа',
    OFFERED: 'Предложение',
    SENT: 'Отправлено',
    DELIVERED: 'Доставлено',
    ACCEPTED: 'Принято',
    DECLINED: 'Отклонено',
    REJECTED: 'Не подтверждено',
    EXPIRED: 'Истекло',
    CONFIRMED: 'Подтверждено',
    CONFLICT: 'Конфликт условий',
    REPLACED: 'Условия обновлены',
    CANCEL_REQUESTED: 'Запрошена отмена',
    RESERVED: 'Часы зарезервированы',
    OPEN: 'Открыто',
  };
  const status = (value) => {
    const key = String(value || 'DRAFT');
    const color = ['ACTIVE', 'ACCEPTED', 'CONFIRMED', 'COMPLETED'].includes(key)
      ? 'green'
      : ['PENDING', 'SENT', 'OFFERED', 'CANCELLING', 'CANCEL_REQUESTED'].includes(key)
        ? 'amber'
        : ['DECLINED', 'CANCELLED', 'CONFLICT'].includes(key)
          ? 'red'
          : ['DELIVERED', 'RESERVED'].includes(key)
            ? 'blue'
            : '';
    return `<span class="status ${color ? 'status-' + color : ''}">${esc(statusNames[key] || key)}</span>`;
  };
  const stars = (rating) =>
    `<span class="stars" aria-label="Оценка ${esc(rating)} из 5">${Array.from({ length: 5 }, (_, i) => `<svg class="icon${i >= Number(rating) ? ' star-empty' : ''}" aria-hidden="true"><use href="#i-star"/></svg>`).join('')}</span>`;
  const competencies = (item) => item.competencies || item.skills || [];
  const skillTags = (list, limit = 5) => {
    const actual = Array.isArray(list) ? list : [];
    return `<div class="tags">${actual
      .slice(0, limit)
      .map(
        (skill) =>
          `<span class="badge">${esc(typeof skill === 'string' ? state.catalog.find((c) => c.competency_id === skill)?.name || skill : skill.name || skill.competency_name || short(skill.competency_id))}</span>`,
      )
      .join(
        '',
      )}${actual.length > limit ? `<span class="badge badge-neutral">+${actual.length - limit}</span>` : ''}${!actual.length ? '<span class="muted small">Компетенции не указаны</span>' : ''}</div>`;
  };
  const keyFor = (object) => {
    const key = `item-${state.items.size}`;
    state.items.set(key, object);
    return key;
  };
  const actionButton = (action, label, object = {}, options = {}) =>
    `<button class="button ${options.primary ? 'button-primary' : ''} ${options.danger ? 'button-danger' : ''} ${options.small ? 'button-small' : ''}" data-action="${esc(action)}" data-item="${keyFor(object)}">${options.icon ? icon(options.icon) : ''}${esc(label)}</button>`;
  const linkButton = (href, label, primary = false, ico = 'arrow') =>
    `<a class="button ${primary ? 'button-primary' : ''}" href="${esc(href)}">${esc(label)}${icon(ico)}</a>`;
  const empty = (title, description, ico = 'inbox', action = '') =>
    `<div class="empty-state"><div class="empty-symbol">${icon(ico)}</div><h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;
  const panel = (title, body, subtitle = '', right = '', footer = '') =>
    `<section class="panel"><div class="panel-header"><div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${right}</div>${body}${footer ? `<div class="panel-footer">${footer}</div>` : ''}</section>`;
  const table = (headers, rows) =>
    `<div class="table-wrap"><table class="data-table"><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const heading = (title, description = '', actions = '') =>
    `<div class="page-heading"><div><h1>${esc(title)}</h1>${description ? `<p>${esc(description)}</p>` : ''}</div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</div>`;
  const errors = {
    forbidden: 'Недостаточно прав для этого действия. Проверьте свою роль и регион.',
    payload_invalid: 'Проверьте заполнение полей.',
    owner_unavailable: 'Регион владельца сейчас недоступен. Попробуйте еще раз позже.',
    stale_replica: 'Копия данных еще не готова. Дождитесь синхронизации и обновите страницу.',
    command_conflict: 'Эта команда уже выполнена с другими параметрами. Обновите страницу.',
    capacity_exceeded:
      'Недостаточно свободных часов в выбранном периоде. Измените нагрузку или даты.',
    terms_mismatch: 'Условия приглашения изменились. Обновите страницу перед ответом.',
    review_not_allowed:
      'Отзыв доступен руководителю проекта после подтвержденного завершения назначения.',
    version_conflict:
      'Данные изменились у другого участника. Обновите страницу и повторите действие.',
    not_found: 'Запись не найдена или больше недоступна.',
    authentication_required: 'Сессия закончилась. Войдите снова.',
  };
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(options.body
          ? { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrfToken }
          : {}),
        ...(options.headers || {}),
      },
      ...options,
    });
    if (response.status === 401) {
      location.assign('/login');
      throw new Error('Войдите в систему.');
    }
    let data;
    try {
      data = await response.json();
    } catch (_) {
      throw new Error('Сервер вернул неожиданный ответ. Повторите попытку.');
    }
    if (!response.ok || data.ok === false || (data.error && !data.items)) {
      const code = typeof data.error === 'object' ? data.error.code : data.error;
      const message = typeof data.error === 'object' ? data.error.message : data.message;
      const error = new Error(
        errors[code] ||
          message ||
          (typeof data.detail === 'string' ? data.detail : '') ||
          `Не удалось выполнить запрос (${response.status}).`,
      );
      error.code = code;
      throw error;
    }
    return data;
  }
  function toast(message, error = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (error ? ' error' : '');
    el.innerHTML = icon(error ? 'alert' : 'check') + `<span>${esc(message)}</span>`;
    document.getElementById('toasts').append(el);
    setTimeout(() => el.remove(), 6500);
  }
  function freshness(data) {
    const info = data?.freshness || data?.replication || {};
    const sources = info.sources || [];
    const unreadied = sources.filter(
      (source) => source.is_stale || source.enabled === false || source.ready === false,
    );
    if (
      data?.stale ||
      data?.is_stale ||
      info.is_stale ||
      data?.initial_sync_pending ||
      unreadied.length
    )
      return `<div class="notice" role="status">${icon('alert')}<div><strong>Свежесть данных не подтверждена.</strong><br>Проверьте состояние подписок. Доступность сотрудника проверяется в его регионе.${unreadied.length ? `<br>Требуют обновления: ${esc([...new Set(unreadied.map((s) => regionName(s.source_region)))].join(', '))}.` : ''}</div></div>`;
    return '';
  }
  const skeleton = () =>
    '<div class="page-heading"><div><div class="skeleton skeleton-title"></div></div></div><div class="stat-grid">' +
    '<div class="skeleton skeleton-card"></div>'.repeat(4) +
    '</div><div class="skeleton skeleton-panel"></div>';
  function renderError(error) {
    view.innerHTML =
      heading('Не удалось загрузить данные', '') +
      `<div class="panel error-state">${empty('Ошибка загрузки', error.message || 'Проверьте подключение к серверу.', 'alert', '<button class="button button-primary" data-action="reload">' + icon('refresh') + 'Повторить запрос</button>')}</div>`;
  }
  async function catalog() {
    if (!state.catalog.length) {
      const result = await api('/api/catalog');
      state.catalog = result.competencies || items(result);
    }
    return state.catalog;
  }
  function employeeCard(employee, index = 0, search = false) {
    const name = nameOf(employee);
    const id = employee.employee_id;
    const owner = employee.owner_region ?? employee.source_region;
    return `<article class="employee-card"><div class="employee-card-head">${avatar(name, index)}<div><h3><a href="/employees/${esc(owner)}/${esc(id)}">${esc(name)}</a></h3><small>${employee.active === false ? 'Профиль неактивен' : 'Специалист команды'}</small></div>${regionBadge(owner)}</div>${skillTags(competencies(employee), 4)}<div class="employee-card-meta"><div><strong>${experience(employee.experience_months)}</strong>опыт работы</div><div><strong>${employee.available_hours_per_week == null ? '-' : num(employee.available_hours_per_week) + ' ч/нед.'}</strong>${search ? 'доступно в периоде' : 'свободная нагрузка'}</div></div>${employee.available_hours_per_week != null ? `<div class="bar-track"><div class="bar-fill" style="width:${Math.max(0, Math.min(100, (Number(employee.available_hours_per_week) / 40) * 100))}%"></div></div>` : ''}<div class="employee-card-footer"><a class="text-link small" href="/employees/${esc(owner)}/${esc(id)}">Открыть профиль ${icon('arrow')}</a>${search && manager() ? actionButton('invite', 'Пригласить', employee, { small: true }) : `<span class="small muted">${Number(owner) === node ? 'Ваш регион' : 'Другой регион'}</span>`}</div></article>`;
  }
  function projectRows(list, limit = Infinity) {
    return list
      .slice(0, limit)
      .map(
        (project) =>
          `<tr><td><a href="/projects/${esc(project.owner_region)}/${esc(project.project_id)}" class="name-cell"><span class="project-icon">${icon('project')}</span><span><strong>${esc(projectName(project))}</strong><small>${project.positions_count != null ? num(project.positions_count) + ' позиций' : 'Командный проект'}</small></span></a></td><td>${regionBadge(project.owner_region)}</td><td>${status(project.status)}</td><td class="muted">${date(project.date_to)}</td><td><a class="icon-button" aria-label="Открыть проект ${esc(projectName(project))}" href="/projects/${esc(project.owner_region)}/${esc(project.project_id)}">${icon('arrow')}</a></td></tr>`,
      );
  }
  const eventNames = {
    'employee.create': 'Создан профиль сотрудника',
    'employee.update': 'Обновлен профиль сотрудника',
    'employee.skills': 'Обновлены компетенции',
    'calendar.capacity': 'Изменена доступная нагрузка',
    'calendar.unavailability': 'Добавлен период отсутствия',
    'calendar.remove': 'Удален период календаря',
    'project.create': 'Создан проект',
    'project.update': 'Обновлен проект',
    'project.transition': 'Изменен статус проекта',
    'position.create': 'Открыта новая позиция',
    'position.update': 'Обновлена позиция',
    'invitation.create': 'Отправлено приглашение',
    'invitation.deliver': 'Приглашение доставлено',
    'invitation.respond': 'Получен ответ на приглашение',
    'invitation.cancel': 'Приглашение отменено',
    'assignment.complete': 'Назначение завершено',
    'assignment.cancel': 'Назначение отменено',
    'review.create': 'Добавлен отзыв',
    'review.update': 'Отзыв отредактирован',
    'terms.replace': 'Предложены новые условия',
    'competency.create': 'Добавлена компетенция',
    'competency.update': 'Обновлена компетенция',
  };
  const eventTitle = (event) =>
    eventNames[
      String(event.kind || event.event_type || event.action || '')
        .toLowerCase()
        .replace(/\.created$/, '.create')
        .replace(/\.updated$/, '.update')
    ] ||
    {
      'INVITATION.ACCEPTED': 'Приглашение принято',
      'INVITATION.DECLINED': 'Приглашение отклонено',
      'INVITATION.DELIVERED': 'Приглашение доставлено',
      'INVITATION.RESULT': 'Обновлен результат приглашения',
      'INVITATION.CANCELLED': 'Приглашение отменено',
      'INVITATION.REPLACED': 'Обновлены условия приглашения',
      'ASSIGNMENT.COMPLETED': 'Назначение завершено',
      'ASSIGNMENT.CANCELLED': 'Назначение отменено',
      'ASSIGNMENT.CONFLICT': 'Изменение календаря затронуло назначение',
      'PROJECT.ACTIVE': 'Проект запущен',
      'PROJECT.READY': 'Команда проекта укомплектована',
      'PROJECT.CANCELLED': 'Проект отменен',
      'PROJECT.CANCELLING': 'Запрошена отмена проекта',
      'PROJECT.COMPLETED': 'Проект завершен',
    }[event.event_type] ||
    event.title ||
    'Обновлены данные проекта';
  function activityList(list) {
    return list.length
      ? `<ul class="activity-list">${list
          .slice(0, 5)
          .map(
            (event) =>
              `<li class="activity-item"><span class="activity-symbol">${icon('history')}</span><div><p>${esc(eventTitle(event))}</p><small>${datetime(event.created_at || event.occurred_at)} · ${regionName(event.owner_region ?? event.source_region ?? node)}</small></div></li>`,
          )
          .join('')}</ul>`
      : '<p class="muted small" style="padding:15px 0">Новые события появятся здесь.</p>';
  }
  function statCard(label, value, note, ico, accent = false) {
    return `<div class="stat-card ${accent ? 'accent' : ''}"><div class="stat-top"><span>${esc(label)}</span>${icon(ico)}</div><div class="stat-value">${num(value)}</div><div class="stat-note">${esc(note)}</div></div>`;
  }
  function renderPersonalDashboard(data) {
    const counts = data.counts || data.stats || {};
    if (has('CATALOG_ADMIN')) {
      view.innerHTML =
        heading(
          'Справочник компетенций',
          '',
          actionButton(
            'competency.create',
            'Добавить компетенцию',
            {},
            { primary: true, icon: 'plus' },
          ),
        ) +
        freshness(data) +
        `<div class="stat-grid">${statCard('Компетенции', counts.competencies || 0, 'Навыки и инструменты', 'book', true)}</div><div>${linkButton('/catalog', 'Открыть справочник')}</div>`;
      return;
    }
    view.innerHTML =
      heading(
        'Мои приглашения и назначения',
        '',
        user.employee_id
          ? linkButton('/employees/' + node + '/' + user.employee_id, 'Мой профиль', false, 'users')
          : '',
      ) +
      freshness(data) +
      `<div class="stat-grid">${statCard('Приглашения', counts.invitations || 0, 'Ожидают вашего решения', 'inbox', true)}${statCard('Назначения', counts.assignments || 0, 'Текущее участие в проектах', 'calendar')}${statCard('Отзывы', counts.reviews || 0, 'Отзывы своего региона о вашей работе', 'star')}</div><div class="detail-grid"><div>${panel('Мои назначения', assignmentTable(data.assignments || []), 'Проекты, в которых вы участвуете')}${panel('Приглашения в проекты', invitationTable(data.invitations || []), 'Прочитать условия и ответить можно на странице приглашений', linkButton('/invitations', 'Открыть приглашения', false, 'inbox'))}</div></div>`;
  }
  function nextSteps() {
    const entries = manager()
      ? [
          [
            '/projects',
            'project',
            'Проверьте состав проектов',
            'Позиции, приглашения и участие команды',
          ],
          ['/search', 'search', 'Поиск сотрудников', 'Поиск по навыкам и доступности'],
        ]
      : has('ANALYST')
        ? [
            ['/analytics', 'chart', 'Отчеты по проектам', 'Показатели и свежесть данных регионов'],
            ['/employees', 'users', 'Профили сотрудников', 'Компетенции специалистов'],
          ]
        : [
            [
              '/employees',
              'users',
              'Редактировать профили',
              'Компетенции и доступность сотрудников',
            ],
          ];
    return entries
      .map(
        ([href, ico, title, caption]) =>
          `<a class="calendar-row" href="${href}"><div>${icon(ico)}<span><strong>${title}</strong><small>${caption}</small></span></div>${icon('chevron')}</a>`,
      )
      .join('');
  }
  function renderDashboard(data) {
    if (has('ANALYST')) {
      renderAnalytics(data);
      return;
    }
    if (!has('MANAGER', 'EDITOR', 'ANALYST')) {
      renderPersonalDashboard(data);
      return;
    }
    const counts = data.counts || data.stats || data;
    const projects = data.projects || data.recent_projects || [];
    const events = data.events || data.recent_events || [];
    const regions = data.regions || [];
    const employees = counts.employees ?? counts.employee_count ?? 0,
      projectCount = counts.projects ?? counts.project_count ?? projects.length,
      assignments = counts.assignments ?? counts.assignment_count ?? 0,
      invitations = counts.invitations ?? counts.pending_invitations ?? 0;
    const maxEmployees = Math.max(
      ...regions.map((r) => Number(r.employees || r.employee_count || 0)),
      1,
    );
    const regionChart = regions.length
      ? regions
          .map(
            (r) =>
              `<div class="region-metric"><div class="bar-label"><span>${esc(regionName(r.owner_region ?? r.region_id))}</span><span>${num(r.employees ?? r.employee_count)} чел.</span></div><div class="bar-track"><div class="bar-fill ${Number(r.owner_region ?? r.region_id) === 2 ? 'copper' : ''}" style="width:${(Number(r.employees ?? r.employee_count ?? 0) / maxEmployees) * 100}%"></div></div></div>`,
          )
          .join('')
      : `<div class="network-status">${[0, 1, 2].map((r) => `<div class="node-tile ${r === node ? 'active' : ''}">${r === node ? '<span class="node-dot"></span>' : ''}<strong>${r === 0 ? 'C' : 'R' + r}</strong><small>${r === node ? 'Ваш узел' : regionName(r)}</small></div>`).join('')}</div>`;
    view.innerHTML =
      heading(
        'Обзор региона',
        '',
        manager() ? linkButton('/search', 'Найти специалиста', true, 'search') : '',
      ) +
      freshness(data) +
      `<div class="stat-grid">${statCard('Сотрудники', employees, 'Активные профили', 'users')}${statCard('Проекты', projectCount, 'Совместная работа', 'project')}${statCard('Назначения', assignments, 'Участие в проектах', 'calendar')}${statCard('Приглашения', invitations, 'Ожидают ответа', 'inbox', true)}</div><div class="dashboard-grid"><div>${panel('Проекты в работе', projects.length ? table(['Проект', 'Регион', 'Статус', 'Завершение', ''], projectRows(projects, 5)) : empty('Проектов пока нет', 'Добавьте проект и укажите позиции.', 'project', manager() ? actionButton('project.create', 'Создать проект', {}, { primary: true, icon: 'plus' }) : ''), '', '<a class="text-link small" href="/projects">Все проекты ' + icon('arrow') + '</a>')}${panel('Последние события', `<div class="panel-body">${activityList(events)}</div>`, '', '<a class="text-link small" href="/events">Вся история ' + icon('arrow') + '</a>')}</div><div class="dashboard-side">${panel('Сотрудники по регионам', `<div class="panel-body">${regionChart}</div>`, '')}${panel('Разделы', `<div class="panel-body">${nextSteps()}</div>`)}</div></div>`;
  }
  function toolbar(placeholder, extra = '') {
    return `<div class="toolbar"><div class="toolbar-left"><div class="search-input-wrap">${icon('search')}<input id="list-filter" type="search" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" value="${esc(state.filter)}"></div>${extra}</div><span class="filter-caption" id="result-count"></span></div>`;
  }
  function filterList(list) {
    const q = state.filter.toLowerCase().trim();
    return list.filter((item) => !q || JSON.stringify(item).toLowerCase().includes(q));
  }
  function renderEmployees(data) {
    const list = filterList(items(data));
    state.employees = items(data);
    const size = 12;
    state.listPage = Math.max(1, Math.min(state.listPage, Math.ceil(list.length / size)));
    const visible = list.slice((state.listPage - 1) * size, state.listPage * size);
    view.innerHTML =
      heading(
        'Сотрудники',
        '',
        editor()
          ? actionButton(
              'employee.create',
              'Добавить сотрудника',
              {},
              { primary: true, icon: 'plus' },
            )
          : '',
      ) +
      freshness(data) +
      toolbar('Найти по имени или компетенции') +
      `<div class="employee-grid" id="collection">${visible.map((item, i) => employeeCard(item, i)).join('')}</div>` +
      (!list.length
        ? `<div class="panel">${empty('Сотрудники не найдены', state.filter ? 'Попробуйте другое имя или сбросьте поиск.' : 'Профили сотрудников появятся после добавления в вашем регионе.', 'users')}</div>`
        : '') +
      (list.length > size
        ? `<div class="pagination"><span>${(state.listPage - 1) * size + 1}-${Math.min(state.listPage * size, list.length)} из ${num(list.length)}</span><div class="pagination-buttons"><button class="button button-small" data-list-page="${state.listPage - 1}" ${state.listPage === 1 ? 'disabled' : ''}>Назад</button><button class="button button-small" data-list-page="${state.listPage + 1}" ${state.listPage * size >= list.length ? 'disabled' : ''}>Далее</button></div></div>`
        : '');
    setCount(list.length);
  }
  function setCount(count) {
    const el = document.getElementById('result-count');
    if (el) el.textContent = `Записей: ${num(count)}`;
  }
  function renderProjects(data) {
    const list = filterList(items(data));
    state.projects = items(data);
    view.innerHTML =
      heading(
        'Проекты',
        '',
        manager()
          ? actionButton('project.create', 'Новый проект', {}, { primary: true, icon: 'plus' })
          : '',
      ) +
      freshness(data) +
      toolbar('Поиск по проектам') +
      (list.length
        ? `<div class="card-grid">${list.map((p) => `<article class="project-card"><div class="project-card-heading"><span class="project-icon">${icon('project')}</span><div class="tags">${regionBadge(p.owner_region)}${status(p.status)}</div></div><h3><a href="/projects/${esc(p.owner_region)}/${esc(p.project_id)}">${esc(projectName(p))}</a></h3><p>${esc((p.description || 'Описание проекта еще не добавлено.').slice(0, 180))}</p><div class="project-card-meta"><span>${icon('calendar')} ${period(p)}</span><a class="text-link" href="/projects/${esc(p.owner_region)}/${esc(p.project_id)}">Открыть ${icon('arrow')}</a></div></article>`).join('')}</div>`
        : `<div class="panel">${empty('Проектов пока нет', state.filter ? 'По этому запросу нет проектов. Измените строку поиска.' : 'Добавьте проект и укажите нужные навыки.', 'project')}</div>`);
    setCount(list.length);
  }
  function calendarRows(list, kind, employee) {
    return list.length
      ? list
          .map(
            (row) =>
              `<div class="calendar-row"><div>${icon('calendar')}<span><strong>${period(row)}</strong><small>${kind === 'CAPACITY' ? num(row.hours_per_week) + ' часов в неделю' : 'Недоступен для новых назначений'}</small></span></div>${canEditEmployee(employee) ? `<div class="row-actions">${actionButton(kind === 'CAPACITY' ? 'calendar.capacity' : 'calendar.unavailability', 'Изменить', { ...row, employee_id: employee.employee_id }, { small: true, icon: 'edit' })}${actionButton('calendar.remove', 'Удалить', { ...row, kind, employee_id: employee.employee_id }, { small: true })}</div>` : ''}</div>`,
          )
          .join('')
      : '<p class="muted small" style="padding:12px 0">Периоды пока не добавлены.</p>';
  }
  function reviewCards(list) {
    return list.length
      ? list
          .map(
            (review) =>
              `<article class="review-card"><div class="review-card-top"><strong>${esc(review.author_nickname || review.author_name || 'Участник проекта')}</strong>${stars(review.rating)}</div><p>${esc(review.comment)}</p><div class="row-actions" style="justify-content:space-between"><small>${datetime(review.updated_at || review.created_at)}${review.project_name ? ' · ' + esc(review.project_name) : ''}</small>${String(review.author_account_id || review.author_id) === String(user.account_id) ? actionButton('review.update', 'Изменить', review, { small: true, icon: 'edit' }) : ''}</div></article>`,
          )
          .join('')
      : '<p class="muted small" style="padding:13px 0">Отзывы появятся после завершенных назначений.</p>';
  }
  function renderEmployee(data) {
    const employee = data.employee || data;
    const can = canEditEmployee(employee);
    const skills = data.skills || data.competencies || competencies(employee);
    const privateData = data.private || data.employee_private || employee;
    view.innerHTML = `<div class="eyebrow"><a href="/employees">СОТРУДНИКИ</a> / ПРОФИЛЬ</div><div class="profile-heading">${avatar(nameOf(employee), Number(employee.owner_region), true)}<div><h1>${esc(nameOf(employee))}</h1><div class="tags">${regionBadge(employee.owner_region)}<span class="badge">${experience(employee.experience_months)} опыта</span>${status(employee.active === false ? 'INACTIVE' : 'ACTIVE')}</div></div><div class="heading-actions">${can ? actionButton('employee.update', 'Редактировать', { ...employee, ...privateData }, { icon: 'edit' }) : ''}${manager() ? actionButton('invite', 'Пригласить в проект', employee, { primary: true, icon: 'plus' }) : ''}</div></div>${freshness(data)}<div class="detail-grid"><div>${panel('Компетенции', `<div class="panel-body" style="padding-top:8px">${skillTags(skills, 100)}</div>`, 'Навыки и инструменты', can ? actionButton('employee.skills', 'Изменить', { ...employee, skills }, { small: true, icon: 'edit' }) : '')}${panel('Доступная нагрузка', `<div class="panel-body">${calendarRows(data.capacity || data.capacity_periods || [], 'CAPACITY', employee)}</div>`, 'Предельное количество часов в неделю для каждого периода', can ? actionButton('calendar.capacity', 'Добавить', { employee_id: employee.employee_id }, { small: true, icon: 'plus' }) : '')}${panel(
      'Периоды отсутствия',
      `<div class="panel-body">${calendarRows(
        (data.unavailability || data.unavailability_periods || []).filter(
          (row) => row.active !== false,
        ),
        'UNAVAILABILITY',
        employee,
      )}</div>`,
      'Отпуск и другие периоды недоступности',
      can
        ? actionButton(
            'calendar.unavailability',
            'Добавить',
            { employee_id: employee.employee_id },
            { small: true, icon: 'plus' },
          )
        : '',
    )}${panel('Участие в проектах', assignmentTable(data.assignments || []), 'Текущие и завершенные назначения')}</div><div>${panel('О специалисте', `<div class="panel-body"><dl class="details-list"><div><dt>Регион</dt><dd>${regionName(employee.owner_region)}</dd></div><div><dt>Опыт</dt><dd>${experience(employee.experience_months)}</dd></div><div><dt>Профиль обновлен</dt><dd>${date(employee.updated_at)}</dd></div>${privateData.full_name ? `<div><dt>Полное имя</dt><dd>${esc(privateData.full_name)}</dd></div>` : ''}${privateData.contact_email ? `<div><dt>Электронная почта</dt><dd>${esc(privateData.contact_email)}</dd></div>` : ''}${privateData.contact_phone ? `<div><dt>Телефон</dt><dd>${esc(privateData.contact_phone)}</dd></div>` : ''}</dl>${own(employee) ? '<p class="network-caption">Контактные данные доступны только в домашнем регионе.</p>' : ''}</div>`)}${panel('Отзывы коллег', `<div class="panel-body">${reviewCards(data.reviews || [])}</div>`, 'Отзывы по завершенным назначениям')}</div></div>`;
  }
  function renderProject(data) {
    const project = data.project || data;
    const can = manager() && own(project);
    const positions = data.positions || [];
    const terminal = ['COMPLETED', 'CANCELLED', 'CANCELLING'].includes(project.status);
    let actions =
      can && ['FORMING', 'READY', 'DRAFT'].includes(project.status)
        ? actionButton('project.update', 'Изменить проект', project, { icon: 'edit' })
        : '';
    if (can && ['READY', 'DRAFT'].includes(project.status))
      actions += actionButton(
        'project.transition',
        'Запустить',
        { ...project, status: 'ACTIVE' },
        { primary: true, icon: 'arrow' },
      );
    if (can && ['ACTIVE', 'READY'].includes(project.status))
      actions += actionButton(
        'project.transition',
        'Завершить',
        { ...project, status: 'COMPLETED' },
        { primary: true, icon: 'check' },
      );
    view.innerHTML =
      heading(
        projectName(project),
        project.description || 'Описание проекта еще не добавлено.',
        actions,
      ) +
      freshness(data) +
      `<div class="tags" style="margin:-7px 0 25px">${status(project.status)}${regionBadge(project.owner_region)}<span class="badge">${period(project)}</span>${can && !terminal ? actionButton('project.transition', 'Отменить проект', { ...project, status: 'CANCELLED' }, { small: true, danger: true }) : ''}</div><div class="detail-grid"><div>${panel('Открытые позиции <small>' + positions.length + '</small>', positions.length ? positions.map((position) => `<div class="panel-body" style="padding-top:15px;border-top:1px solid var(--line)"><div class="split-heading"><h3>${esc(position.title)}</h3><div class="row-actions">${can && !terminal ? actionButton('position.update', 'Изменить', { ...position, project }, { small: true, icon: 'edit' }) : ''}</div></div>${skillTags(competencies(position).length ? competencies(position) : position.competency_ids || [], 8)}<dl class="facts"><div><dt>Нагрузка</dt><dd>${num(position.hours_per_week)} ч/нед.</dd></div><div><dt>Опыт от</dt><dd>${experience(position.min_experience)}</dd></div></dl>${can && !terminal ? `<div style="margin-top:20px">${linkButton('/search?position_owner=' + project.owner_region + '&position_id=' + position.position_id, 'Подобрать специалиста', false, 'search')}</div>` : ''}</div>`).join('') : empty('Позиции пока не добавлены', 'Добавьте позицию, необходимые компетенции и планируемую нагрузку.', 'users'), 'Роли, навыки и ожидаемая занятость', can && !terminal ? actionButton('position.create', 'Добавить позицию', { project_id: project.project_id }, { small: true, icon: 'plus' }) : '')}${panel('Команда проекта', assignmentTable(data.assignments || []), 'Подтвержденные назначения')}${panel('Приглашения', invitationTable(data.invitations || []), 'Приглашение резервирует часы только после согласия сотрудника')}</div><div>${panel('Паспорт проекта', `<div class="panel-body"><dl class="details-list"><div><dt>Регион владельца</dt><dd>${regionName(project.owner_region)}</dd></div><div><dt>Начало</dt><dd>${date(project.date_from)}</dd></div><div><dt>Завершение</dt><dd>${date(project.date_to)}</dd></div><div><dt>Позиции</dt><dd>${num(positions.length)}</dd></div><div><dt>Последнее изменение</dt><dd>${date(project.updated_at)}</dd></div></dl></div>`)}${panel('Отзывы участников', `<div class="panel-body">${reviewCards(data.reviews || [])}</div>`, '')}</div></div>`;
  }
  function invitationTable(list) {
    return list.length
      ? table(
          ['Специалист', 'Условия', 'Статус', ''],
          list.map(
            (inv) =>
              `<tr><td><div class="name-cell"><span><strong>${esc(nameOf(inv))}</strong><small>${regionName(inv.employee_region)}</small></span></div></td><td>${num(inv.hours_per_week || inv.terms_snapshot?.hours_per_week)} ч/нед.</td><td>${status(inv.status)}</td><td>${manager() && own(inv) && !['ACCEPTED', 'CANCELLED', 'DECLINED', 'COMPLETED', 'EXPIRED', 'REPLACED'].includes(inv.status) ? actionButton('invitation.cancel', 'Отменить', inv, { small: true }) : manager() && own(inv) && inv.status === 'ACCEPTED' ? actionButton('terms.replace', 'Новые условия', inv, { small: true }) : ''}</td></tr>`,
          ),
        )
      : `<div class="panel-body"><p class="muted small" style="padding:12px 0">Приглашений пока нет. Подберите специалиста для одной из позиций.</p></div>`;
  }
  function assignmentTable(list) {
    return list.length
      ? table(
          ['Участник / проект', 'Период', 'Нагрузка', 'Статус', ''],
          list.map(
            (assignment) =>
              `<tr><td><div class="name-cell">${avatar(nameOf(assignment), Number(assignment.owner_region))}<span><strong>${esc(assignment.employee_nickname || assignment.employee_name || assignment.project_name || short(assignment.employee_id))}</strong><small>${esc(assignment.position_title || assignment.project_name || short(assignment.project_id))}</small></span></div></td><td class="muted">${period(assignment)}</td><td>${num(assignment.hours_per_week)} ч/нед.</td><td>${status(assignment.status)}${assignment.employee_active === false && ['ACTIVE', 'CONFLICT'].includes(assignment.status) ? '<p class="small">Сотрудник деактивирован. Проверьте назначение.</p>' : ''}</td><td><div class="row-actions">${assignment.status === 'COMPLETED' && manager() && Number(assignment.project_region) === node ? actionButton('review.create', 'Оставить отзыв', assignment, { small: true, icon: 'star' }) : ''}${manager() && Number(assignment.project_region) === node && ['ACTIVE', 'CONFIRMED', 'CONFLICT'].includes(assignment.status) ? actionButton('assignment.complete', 'Завершить', assignment, { small: true }) + actionButton('assignment.cancel', 'Отменить', assignment, { small: true, danger: true }) : ''}</div></td></tr>`,
          ),
        )
      : `<div class="panel-body"><p class="muted small" style="padding:12px 0">После согласия на приглашение здесь появится назначение.</p></div>`;
  }
  function renderAssignments(data) {
    const list = filterList(items(data));
    view.innerHTML =
      heading('Назначения', 'Подтвержденное участие в проектах и закрепленная нагрузка.') +
      freshness(data) +
      toolbar('Найти участника или проект') +
      panel(
        'Участие в проектах <small>' + num(list.length) + '</small>',
        assignmentTable(list),
        'Статус «Конфликт условий» сохраняет ранее занятые часы',
      );
    setCount(list.length);
  }
  function renderInvitations(data) {
    const list = filterList(items(data));
    view.innerHTML =
      heading('Приглашения', '') +
      freshness(data) +
      toolbar('Поиск по приглашениям') +
      (list.length
        ? `<div class="inbox-list">${list
            .map((inv) => {
              const terms = inv.terms_snapshot || inv;
              const mine =
                String(inv.employee_id) === String(user.employee_id) &&
                Number(inv.employee_region ?? inv.owner_region) === node;
              const pending = ['PENDING', 'SENT', 'DELIVERED', 'OFFERED'].includes(inv.status);
              const canManage = manager() && own(inv);
              return `<article class="invitation-card"><div><div class="tags">${regionBadge(inv.project_region ?? inv.owner_region)}<span class="small muted">${esc(inv.project_name || 'Проект ' + short(inv.project_id))}</span></div><h3>${esc(titleOf(inv))}</h3><div class="invitation-terms"><span>Специалист: <strong>${esc(nameOf(inv))}</strong></span><span>${period(terms)}</span><span><strong>${num(terms.hours_per_week)} ч/нед.</strong></span></div>${skillTags(inv.competencies || terms.competencies || terms.competency_ids || [], 6)}</div><div class="invitation-card-side">${status(inv.status)}<small>${datetime(inv.created_at || inv.updated_at)}</small><div class="row-actions">${mine && pending ? actionButton('invitation.respond', 'Отклонить', { ...inv, decision: 'DECLINED' }, { small: true }) + actionButton('invitation.respond', 'Принять', { ...inv, decision: 'ACCEPTED' }, { small: true, primary: true, icon: 'check' }) : ''}${canManage && pending ? actionButton('invitation.cancel', 'Отменить', inv, { small: true, danger: true }) : ''}${canManage && ['ACCEPTED', 'CONFIRMED'].includes(inv.status) ? actionButton('terms.replace', 'Новые условия', inv, { small: true, icon: 'edit' }) : ''}</div></div></article>`;
            })
            .join('')}</div>`
        : `<div class="panel">${empty('Приглашений пока нет', state.filter ? 'Приглашений по этому запросу нет.' : 'Новые приглашения в проекты появятся здесь. ', 'inbox')}</div>`);
    setCount(list.length);
  }
  function renderReviews(data) {
    const list = filterList(items(data));
    view.innerHTML =
      heading('Отзывы', '', linkButton('/assignments', 'К назначениям', false, 'calendar')) +
      freshness(data) +
      toolbar('Поиск по отзывам') +
      (list.length
        ? `<div class="card-grid">${list.map((review) => `<section class="panel"><div class="panel-header"><div><h2>${esc(review.employee_nickname || review.employee_name || review.project_name || 'Обратная связь')}</h2><p>${esc(review.project_name || 'Проект ' + short(review.project_id))}</p></div>${regionBadge(review.owner_region)}</div><div class="panel-body">${reviewCards([review])}</div></section>`).join('')}</div>`
        : `<div class="panel">${empty('Отзывов пока нет', 'После завершения назначения руководитель проекта сможет оставить отзыв о вкладе сотрудника.', 'star')}</div>`);
    setCount(list.length);
  }
  function renderCatalog(data) {
    const all = data.competencies || items(data);
    state.catalog = all;
    const list = filterList(all);
    const can = node === 0 && has('CATALOG_ADMIN');
    view.innerHTML =
      heading(
        'Компетенции',
        'Единый справочник навыков и инструментов для всех регионов.',
        can
          ? actionButton(
              'competency.create',
              'Добавить компетенцию',
              {},
              { primary: true, icon: 'plus' },
            )
          : '',
      ) +
      freshness(data) +
      toolbar('Найти навык или инструмент') +
      panel(
        'Справочник <small>' + num(list.length) + '</small>',
        list.length
          ? table(
              ['Название', 'Тип', 'Описание', 'Статус', ''],
              list.map(
                (skill) =>
                  `<tr><td><strong>${esc(skill.name)}</strong></td><td><span class="badge">${skill.kind === 'TOOL' ? 'Инструмент' : 'Навык'}</span></td><td style="white-space:normal;max-width:350px" class="muted">${esc(skill.description || '-')}</td><td>${skill.active === false ? status('INACTIVE') : status('ACTIVE')}</td><td>${can ? actionButton('competency.update', 'Изменить', skill, { small: true, icon: 'edit' }) : ''}</td></tr>`,
              ),
            )
          : empty(
              'Справочник пока пуст',
              'Добавьте компетенции, чтобы сотрудники и проекты говорили на одном языке.',
              'book',
            ),
        'Изменения справочника распространяются из центрального офиса в регионы',
      );
    setCount(list.length);
  }
  function renderAnalytics(data) {
    const projects = data.project_reports || [];
    const participants = data.project_participants || [];
    const cards = projects.map(
      (p) =>
        `<tr><td>${esc(p.project_name)}</td><td>${regionBadge(p.owner_region)}</td><td>${status(p.project_status)}</td><td>${num(p.planned_hours)}</td><td>${num(p.participants_count)}</td><td>${num(p.completed_count)}</td></tr>`,
    );
    const rows = participants.map(
      (p) =>
        `<tr><td>${esc(p.project_name || p.project_id)}</td><td>${esc(p.nickname || p.employee_id)}</td><td>${regionBadge(p.owner_region)}</td><td>${period(p)}</td><td>${num(p.hours_per_week)}</td><td>${status(p.status)}</td></tr>`,
    );
    view.innerHTML =
      heading(
        'Аналитика проектов',
        'Карточки проектов и участия из локальных копий двух регионов.',
      ) +
      freshness(data) +
      panel(
        'Проекты',
        table(['Проект', 'Регион', 'Статус', 'План, чел.·ч', 'Участники', 'Завершено'], cards),
      ) +
      panel(
        'Участия',
        rows.length
          ? table(
              ['Проект', 'Сотрудник', 'Регион сотрудника', 'Период', 'Часов в неделю', 'Статус'],
              rows,
            )
          : empty(
              'Назначений пока нет',
              'После подтверждения участия здесь появится строка назначения.',
              'users',
            ),
      ) +
      freshnessPanel(data.freshness);
  }
  function freshnessPanel(info) {
    const sources = info?.sources || [];
    return panel(
      'Свежесть данных',
      `<div class="panel-body">${sources.length ? sources.map((source) => `<div class="calendar-row"><div><span><strong>${regionName(source.source_region)}</strong><small>${source.last_received_at ? 'Получено: ' + datetime(source.last_received_at) : 'Получение данных еще не подтверждено'}</small></span></div><span class="badge ${source.ready && !source.is_stale ? 'badge-neutral' : 'badge-copper'}">${source.is_stale ? 'Свежесть не подтверждена' : source.ready ? 'Готово' : 'Ожидание'}</span></div>`).join('') : '<p class="muted small" style="padding:15px 0">Сведения о получении данных пока недоступны.</p>'}<p class="network-caption">Время получения показывает последнюю зарегистрированную синхронизацию. Показатели могут обновляться с задержкой.</p></div>`,
    );
  }
  function renderEvents(data) {
    const list = filterList(items(data));
    view.innerHTML =
      heading('История событий', '') +
      freshness(data) +
      toolbar('Найти событие') +
      panel(
        'Лента изменений',
        list.length
          ? `<div class="panel-body"><ol class="timeline">${list.map((event) => `<li class="timeline-item"><span class="activity-symbol">${icon('history')}</span><div class="timeline-content"><h3>${esc(eventTitle(event))}</h3><p>${regionName(event.owner_region ?? event.source_region ?? node)}${event.entity_id ? ' · ' + short(event.entity_id) : ''}${event.actor_login ? ' · ' + esc(event.actor_login) : ''}</p><time>${datetime(event.created_at || event.occurred_at)}</time>${event.payload || event.details ? `<details><summary>Подробности события</summary><pre>${esc(JSON.stringify(event.payload || event.details, null, 2))}</pre></details>` : ''}</div></li>`).join('')}</ol></div>`
          : empty(
              'Событий пока нет',
              'Создание проектов, приглашения и другие изменения появятся в этой ленте.',
              'history',
            ),
      );
    setCount(list.length);
  }
  async function renderSearch(data = null) {
    const params = new URLSearchParams(location.search);
    let skills = [];
    try {
      skills = await catalog();
    } catch (error) {
      toast('Не удалось загрузить справочник: ' + error.message, true);
    }
    const constraints = data?.position;
    if (constraints) {
      for (const key of ['date_from', 'date_to', 'hours_per_week', 'min_experience'])
        if (constraints[key] != null)
          params.set(
            key === 'min_experience' ? 'experience_months' : key,
            String(constraints[key]),
          );
      params.set('competencies', (constraints.competency_ids || []).join(','));
    }
    const selected = (params.get('competencies') || '').split(',').filter(Boolean);
    state.positionMode = constraints?.search_mode || data?.mode || null;
    state.mode =
      params.get('region_mode') ||
      { OWN_FIRST: 'LOCAL_FIRST', OWN_ONLY: 'LOCAL', ALL: 'ALL' }[
        data?.mode || constraints?.search_mode
      ] ||
      'LOCAL_FIRST';
    state.page = Number(params.get('page') || 1);
    const position = params.get('position_id');
    view.innerHTML =
      heading(
        'Поиск специалистов',
        'Поиск учитывает навыки, опыт и свободные часы в каждый рабочий день.',
      ) +
      (data ? freshness(data) : '') +
      `<form id="search-form" class="filters-panel">${position ? `<div class="notice notice-info">${icon('project')}<span>Подбор для позиции проекта. Условия позиции применяются к поиску автоматически.</span></div><input type="hidden" name="position_id" value="${esc(position)}"><input type="hidden" name="position_owner" value="${esc(params.get('position_owner') || node)}">` : ''}<div class="filters-grid" ${position && !constraints ? 'hidden' : ''}><div class="filter-field"><label for="search-query">Имя или никнейм</label><input id="search-query" name="query" placeholder="Например, Алексей" value="${esc(params.get('query') || '')}" ${position ? 'disabled' : ''}></div><div class="filter-field"><label for="search-experience">Опыт от, месяцев</label><input id="search-experience" name="experience_months" type="number" min="0" max="1200" value="${esc(params.get('experience_months') || '0')}" ${position ? 'disabled' : ''}></div><div class="filter-field"><label for="search-hours">Нагрузка, часов в неделю</label><input id="search-hours" name="hours_per_week" type="number" min="0.5" max="40" step="0.5" value="${esc(params.get('hours_per_week') || '20')}" ${position ? 'disabled' : ''} required></div><div class="filter-field"><label for="skill-filter">Необходимые компетенции</label><input id="skill-filter" type="search" placeholder="Найти компетенцию" ${position ? 'disabled' : ''}><div class="filter-competencies">${
        skills
          .filter((s) => s.active !== false)
          .map(
            (skill) =>
              `<label class="checkbox-chip"><input type="checkbox" name="competency" value="${esc(skill.competency_id)}" ${selected.includes(skill.competency_id) ? 'checked' : ''} ${position ? 'disabled' : ''}>${esc(skill.name)}</label>`,
          )
          .join('') || '<span class="muted small">В справочнике пока нет компетенций.</span>'
      }</div></div><div class="filter-field"><label for="search-from">Начало периода</label><input id="search-from" name="date_from" type="date" value="${esc(params.get('date_from') || localISO(new Date()))}" ${position ? 'disabled' : ''} required></div><div class="filter-field"><label for="search-to">Окончание периода</label><input id="search-to" name="date_to" type="date" value="${esc(params.get('date_to') || localISO(new Date(Date.now() + 30 * 86400000)))}" ${position ? 'disabled' : ''} required></div></div><div class="filters-bottom"><div class="segmented" role="group" aria-label="Регионы поиска">${[
        ['LOCAL', 'Свой регион'],
        ['ALL', 'Все регионы'],
        ['LOCAL_FIRST', 'Сначала свой'],
      ]
        .map(
          ([mode, label]) =>
            `<button type="button" data-mode="${mode}" class="${state.mode === mode ? 'active' : ''}" aria-pressed="${state.mode === mode}">${label}</button>`,
        )
        .join(
          '',
        )}</div><span class="filter-caption">Все выбранные навыки обязательны</span><button class="button button-primary" type="submit">${icon('search')}Найти специалистов</button></div></form><div id="search-results">${data ? searchResults(data) : `<div class="panel">${empty('Укажите условия поиска', 'Выберите компетенции, период и нагрузку. Мы проверим доступность на каждый рабочий день.', 'search')}</div>`}</div>`;
  }
  function searchResults(data) {
    const list = items(data);
    const total = data.total ?? list.length;
    return `<div class="split-heading"><h2>Подходящие специалисты <span class="count-pill">${num(total)}</span></h2><span class="filter-caption">${['OWN', 'OWN_ONLY'].includes(data.mode) ? 'Свой регион' : data.mode === 'ALL' ? 'Все регионы' : 'Сначала свой регион'}</span></div>${list.length ? `<div class="employee-grid">${list.map((employee, i) => employeeCard(employee, i, true)).join('')}</div>` : `<div class="panel">${empty('Совпадений пока нет', 'Попробуйте снизить нагрузку, расширить период или изменить набор компетенций.', 'search')}</div>`}${Number(total) > Number(data.page_size || 25) ? `<div class="pagination"><span>Страница ${num(data.page || state.page)} · всего ${num(total)} специалистов</span><div class="pagination-buttons"><button class="button button-small" data-search-page="${Math.max(1, (data.page || state.page) - 1)}" ${(data.page || state.page) <= 1 ? 'disabled' : ''}>Назад</button><button class="button button-small" data-search-page="${(data.page || state.page) + 1}" ${(data.page || state.page) * Number(data.page_size || 25) >= Number(total) ? 'disabled' : ''}>Далее</button></div></div>` : ''}`;
  }
  async function performSearch(page = 1) {
    const form = document.getElementById('search-form');
    if (!form.reportValidity()) return;
    const fields = new FormData(form);
    if (!fields.get('position_id') && fields.get('date_from') > fields.get('date_to')) {
      toast('Окончание периода должно быть не раньше начала.', true);
      return;
    }
    const params = new URLSearchParams();
    for (const [key, value] of fields.entries()) {
      if (key !== 'competency' && String(value).trim()) params.set(key, String(value));
    }
    params.set('competencies', fields.getAll('competency').join(','));
    params.set('region_mode', state.mode);
    params.set('page', String(page));
    history.replaceState({}, '', '/search?' + params);
    state.page = page;
    const results = document.getElementById('search-results'),
      submit = form.querySelector('[type=submit]');
    results.innerHTML = '<div class="skeleton skeleton-panel"></div>';
    submit.disabled = true;
    try {
      const positionId = fields.get('position_id'),
        savedMode = { LOCAL_FIRST: 'OWN_FIRST', LOCAL: 'OWN_ONLY', ALL: 'ALL' }[state.mode];
      if (positionId && state.positionMode !== savedMode) {
        const signature = positionId + ':' + savedMode;
        if (state.searchCommand?.signature !== signature)
          state.searchCommand = { signature, id: uuid() };
        await api('/api/actions/position.update', {
          method: 'POST',
          body: JSON.stringify({
            position_id: positionId,
            search_mode: savedMode,
            command_id: state.searchCommand.id,
          }),
        });
        state.positionMode = savedMode;
        state.searchCommand = null;
      }
      const data = await api('/api/search?' + params);
      state.data = data;
      results.innerHTML = freshness(data) + searchResults(data);
    } catch (error) {
      results.innerHTML = `<div class="panel error-state">${empty('Поиск сейчас недоступен', error.message, 'alert', '<button class="button" data-action="search-retry">' + icon('refresh') + 'Повторить поиск</button>')}</div>`;
    } finally {
      submit.disabled = false;
    }
  }
  function field(name, label, type = 'text', value = '', options = {}) {
    return { name, label, type, value, ...options };
  }
  function fieldHtml(f) {
    const id = 'field-' + f.name;
    const common = `id="${id}" name="${esc(f.name)}" ${f.required ? 'required' : ''} ${f.min != null ? 'min="' + esc(f.min) + '"' : ''} ${f.max != null ? 'max="' + esc(f.max) + '"' : ''} ${f.step != null ? 'step="' + esc(f.step) + '"' : ''} ${f.maxLength ? 'maxlength="' + esc(f.maxLength) + '"' : ''}`;
    let input;
    if (f.type === 'checkbox')
      input = `<label class="form-checkbox" for="${id}"><input ${common} type="checkbox" ${f.value ? 'checked' : ''}>${esc(f.label)}</label>`;
    else if (f.type === 'multiselect')
      input = `<div class="checkbox-list">${f.options.map((option) => `<label><input type="checkbox" name="${esc(f.name)}" value="${esc(option.value)}" ${(f.value || []).includes(option.value) ? 'checked' : ''}>${esc(option.label)}</label>`).join('') || '<p class="muted small">В справочнике пока нет доступных компетенций.</p>'}</div>`;
    else if (f.type === 'select')
      input = `<select ${common}>${(f.options || []).map((option) => `<option value="${esc(option.value)}" ${String(f.value) === String(option.value) ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`;
    else if (f.type === 'textarea')
      input = `<textarea ${common} placeholder="${esc(f.placeholder || '')}">${esc(f.value)}</textarea>`;
    else
      input = `<input ${common} type="${esc(f.type)}" value="${esc(f.value)}" placeholder="${esc(f.placeholder || '')}" ${f.type === 'number' ? 'inputmode="decimal"' : ''}>`;
    return `<div class="form-field ${f.full ? 'full' : ''}">${f.type !== 'checkbox' ? `<label ${f.type === 'multiselect' ? '' : 'for="' + id + '"'}>${esc(f.label)}${f.required ? ' <span aria-hidden="true">*</span>' : ''}</label>` : ''}${input}${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
  }
  function closeDialog() {
    if (!dialog.querySelector('form')?.dataset.submitting) dialog.close();
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function showForm(title, description, fields, action, base = {}, options = {}) {
    document.getElementById('dialog-content').innerHTML =
      `<form id="mutation-form"><div class="modal-header"><div><h2 id="dialog-title">${esc(title)}</h2><p id="dialog-description">${esc(description)}</p></div><button class="icon-button" type="button" data-close aria-label="Закрыть">${icon('close')}</button></div><div class="modal-body">${options.notice ? `<div class="notice ${options.danger ? 'notice-error' : 'notice-info'}">${icon(options.danger ? 'alert' : 'inbox')}<span>${esc(options.notice)}</span></div>` : ''}<div class="form-grid">${fields.map(fieldHtml).join('')}</div><div id="form-error" role="alert"></div></div><div class="modal-footer"><button class="button" type="button" data-close>Отмена</button><button class="button ${options.danger ? 'button-danger' : 'button-primary'}" type="submit">${esc(options.submit || 'Сохранить')}</button></div></form>`;
    dialog.setAttribute('aria-labelledby', 'dialog-title');
    dialog.setAttribute('aria-describedby', 'dialog-description');
    dialog.showModal();
    const form = document.getElementById('mutation-form');
    let previousSignature = '',
      commandId = '';
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.submitting || !form.reportValidity()) return;
      const formData = new FormData(form);
      const payload = { ...base };
      for (const f of fields) {
        if (f.type === 'checkbox') payload[f.name] = formData.has(f.name);
        else if (f.type === 'multiselect') payload[f.name] = formData.getAll(f.name);
        else if (f.type === 'number') payload[f.name] = Number(formData.get(f.name));
        else payload[f.name] = String(formData.get(f.name) || '').trim();
      }
      const errorBox = document.getElementById('form-error');
      errorBox.innerHTML = '';
      if (payload.date_from && payload.date_to && payload.date_from > payload.date_to) {
        errorBox.innerHTML =
          '<div class="notice notice-error form-error">Дата окончания должна быть не раньше даты начала.</div>';
        return;
      }
      const signature = JSON.stringify(payload);
      if (signature !== previousSignature) {
        commandId = uuid();
        previousSignature = signature;
      }
      payload.command_id = commandId;
      form.dataset.submitting = 'true';
      const submit = form.querySelector('[type=submit]');
      const previousText = submit.textContent;
      submit.disabled = true;
      submit.textContent = 'Сохраняем…';
      try {
        await api('/api/actions/' + action, { method: 'POST', body: JSON.stringify(payload) });
        dialog.close();
        toast(options.success || 'Изменения сохранены.');
        if (action.startsWith('competency.')) state.catalog = [];
        await load(false);
      } catch (error) {
        errorBox.innerHTML = `<div class="notice notice-error form-error">${icon('alert')}<span>${esc(error.message)}</span></div>`;
        errorBox.scrollIntoView({ block: 'nearest' });
      } finally {
        delete form.dataset.submitting;
        submit.disabled = false;
        submit.textContent = previousText;
      }
    });
  }
  function confirmAction(title, description, action, base, options = {}) {
    showForm(title, description, [], action, base, { submit: 'Подтвердить', ...options });
  }
  async function skillsField(selected = []) {
    const list = await catalog();
    return field('competency_ids', 'Компетенции', 'multiselect', selected, {
      full: true,
      options: list
        .filter((s) => s.active !== false || selected.includes(s.competency_id))
        .map((s) => ({ value: s.competency_id, label: s.name })),
    });
  }
  async function invite(employee) {
    const params = new URLSearchParams(location.search);
    let positions = [];
    const selected = params.get('position_id');
    if (selected) {
      const data = state.data;
      positions = [{ value: selected, label: data?.position?.title || 'Текущая позиция проекта' }];
    } else {
      const projects = items(await api('/api/projects')).filter(
        (p) => own(p) && !['CANCELLED', 'CANCELLING', 'COMPLETED'].includes(p.status),
      );
      const results = await Promise.allSettled(
        projects.map((p) => api('/api/projects/' + p.owner_region + '/' + p.project_id)),
      );
      for (let i = 0; i < results.length; i++) {
        if (results[i].status === 'fulfilled')
          positions.push(
            ...(results[i].value.positions || []).map((position) => ({
              value: position.position_id,
              label: projects[i].name + ' · ' + position.title,
            })),
          );
      }
      if (results.some((r) => r.status === 'rejected'))
        toast('Часть позиций не удалось загрузить. Доступные позиции показаны в списке.', true);
    }
    if (!positions.length) {
      toast('Сначала создайте проект и добавьте позицию для специалиста.', true);
      return;
    }
    showForm(
      'Пригласить в проект',
      `${nameOf(employee)} · ${regionName(employee.owner_region ?? employee.source_region)}`,
      [
        field('position_id', 'Позиция проекта', 'select', selected || positions[0].value, {
          required: true,
          full: true,
          options: positions,
        }),
      ],
      'invitation.create',
      {
        employee_id: employee.employee_id,
        employee_region: Number(employee.owner_region ?? employee.source_region),
      },
      {
        submit: 'Отправить приглашение',
        notice:
          'Сотрудник получит условия и самостоятельно примет решение. До согласия часы остаются свободными.',
        success: 'Приглашение отправлено. Доставка в другой регион может занять время.',
      },
    );
  }
  async function dispatch(action, item = {}) {
    if (action === 'reload') {
      await load();
      return;
    }
    if (action === 'search-retry') {
      await performSearch(state.page);
      return;
    }
    if (action === 'invite') {
      await invite(item);
      return;
    }
    if (action === 'employee.create' || action === 'employee.update') {
      const updating = action.endsWith('update');
      showForm(
        updating ? 'Редактировать профиль' : 'Новый сотрудник',
        '',
        [
          field('nickname', 'Имя в команде', 'text', item.nickname || '', {
            required: true,
            maxLength: 100,
            full: true,
            placeholder: 'Например, Александр Волков',
          }),
          field(
            'experience_months',
            'Опыт работы, месяцев',
            'number',
            item.experience_months ?? 0,
            { required: true, min: 0, max: 1200, step: 1 },
          ),
          field('active', 'Активный профиль', 'checkbox', item.active !== false),
          field('last_name', 'Фамилия', 'text', item.last_name || '', { maxLength: 100 }),
          field('first_name', 'Имя', 'text', item.first_name || '', { maxLength: 100 }),
          field('patronymic', 'Отчество', 'text', item.patronymic || '', { maxLength: 100 }),
          field('contact_email', 'Электронная почта', 'email', item.contact_email || '', {
            maxLength: 254,
          }),
          field('contact_phone', 'Телефон', 'tel', item.contact_phone || '', { maxLength: 40 }),
        ],
        action,
        updating ? { employee_id: item.employee_id, version: item.schedule_version } : {},
        { notice: 'Полное имя и контакты хранятся только в домашнем регионе сотрудника.' },
      );
      return;
    }
    if (action === 'employee.skills') {
      const ids = (item.skills || competencies(item)).map((s) =>
        typeof s === 'string' ? s : s.competency_id,
      );
      showForm(
        'Компетенции сотрудника',
        nameOf(item),
        [await skillsField(ids)],
        action,
        { employee_id: item.employee_id },
        {
          notice:
            'Сохраняется весь выбранный набор компетенций. Снятая отметка удаляет компетенцию из профиля.',
        },
      );
      return;
    }
    if (action === 'calendar.capacity' || action === 'calendar.unavailability') {
      const fields = [
        field('date_from', 'Начало периода', 'date', inputDate(item.date_from), { required: true }),
        field('date_to', 'Окончание периода', 'date', inputDate(item.date_to), { required: true }),
      ];
      if (action === 'calendar.capacity')
        fields.push(
          field('hours_per_week', 'Часов в неделю', 'number', item.hours_per_week ?? 40, {
            required: true,
            min: 0.5,
            max: 40,
            step: 0.5,
            full: true,
            hint: 'От 0,5 до 40 часов, с шагом 0,5.',
          }),
        );
      showForm(
        action === 'calendar.capacity' ? 'Доступная нагрузка' : 'Период отсутствия',
        'Календарь используется при подборе и подтверждении приглашений.',
        fields,
        action,
        { employee_id: item.employee_id, ...(item.id ? { id: item.id } : {}) },
        {
          notice:
            'Доступность пересчитывается при сохранении. Конфликтующие назначения будут отмечены, занятые часы сохранятся.',
        },
      );
      return;
    }
    if (action === 'calendar.remove') {
      confirmAction(
        'Удалить период?',
        'Этот период будет удален из календаря сотрудника.',
        action,
        { employee_id: item.employee_id, id: item.id, kind: item.kind },
        { submit: 'Удалить период', danger: true },
      );
      return;
    }
    if (action === 'project.create' || action === 'project.update') {
      const updating = action.endsWith('update');
      showForm(
        updating ? 'Редактировать проект' : 'Новый проект',
        '',
        [
          field('name', 'Название проекта', 'text', item.name || '', {
            required: true,
            maxLength: 150,
            full: true,
          }),
          field('description', 'Описание', 'textarea', item.description || '', {
            maxLength: 10000,
            full: true,
            placeholder: 'Какую задачу решает проект и какой результат ожидается?',
          }),
          field('date_from', 'Начало проекта', 'date', inputDate(item.date_from), {
            required: true,
          }),
          field('date_to', 'Завершение проекта', 'date', inputDate(item.date_to), {
            required: true,
          }),
        ],
        action,
        updating ? { project_id: item.project_id, version: item.version } : {},
        { submit: updating ? 'Сохранить изменения' : 'Создать проект' },
      );
      return;
    }
    if (action === 'project.transition') {
      const labels = {
        ACTIVE: ['Запустить проект?', 'Статус проекта изменится на «Активен».', 'Запустить проект'],
        COMPLETED: [
          'Завершить проект?',
          'Сначала завершите все назначения и дождитесь подтверждений из регионов сотрудников.',
          'Завершить проект',
        ],
        CANCELLED: [
          'Отменить проект?',
          'Приглашения и назначения будут отменяться в регионах участников. Проект останется в истории.',
          'Отменить проект',
        ],
      };
      const selected = labels[item.status];
      confirmAction(
        selected[0],
        selected[1],
        action,
        { project_id: item.project_id, version: item.version, status: item.status },
        {
          submit: selected[2],
          danger: item.status === 'CANCELLED',
          success: 'Изменение статуса принято. Межрегиональные подтверждения поступают асинхронно.',
        },
      );
      return;
    }
    if (action === 'position.create' || action === 'position.update') {
      const updating = action.endsWith('update');
      const selected = (item.competencies || item.competency_ids || []).map((s) =>
        typeof s === 'string' ? s : s.competency_id,
      );
      showForm(
        updating ? 'Редактировать позицию' : 'Новая позиция',
        'Задайте требования и нужную нагрузку специалиста.',
        [
          field('title', 'Название роли', 'text', item.title || '', {
            required: true,
            maxLength: 120,
            full: true,
          }),
          field('min_experience', 'Опыт от, месяцев', 'number', item.min_experience ?? 0, {
            required: true,
            min: 0,
            max: 1200,
            step: 1,
          }),
          field('hours_per_week', 'Часов в неделю', 'number', item.hours_per_week ?? 20, {
            required: true,
            min: 0.5,
            max: 40,
            step: 0.5,
          }),
          field(
            'search_mode',
            'Где искать специалистов',
            'select',
            item.search_mode || 'OWN_FIRST',
            {
              full: true,
              options: [
                { value: 'OWN_FIRST', label: 'Все регионы, сначала свой' },
                { value: 'OWN_ONLY', label: 'Только свой регион' },
                { value: 'ALL', label: 'Все регионы' },
              ],
            },
          ),
          await skillsField(selected),
        ],
        action,
        updating ? { position_id: item.position_id } : { project_id: item.project_id },
        {
          notice: updating
            ? 'Изменение позиции не меняет уже отправленные условия приглашений.'
            : undefined,
        },
      );
      return;
    }
    if (action === 'invitation.respond') {
      const accept = item.decision === 'ACCEPTED';
      confirmAction(
        accept ? 'Принять приглашение?' : 'Отклонить приглашение?',
        accept
          ? 'После подтверждения часы будут закреплены за проектом. Доступность еще раз проверится по вашему календарю.'
          : 'Руководитель проекта получит ваш ответ. Свободная нагрузка не изменится.',
        action,
        {
          invitation_id: item.invitation_id,
          project_region: item.project_region,
          decision: item.decision,
          terms_version: item.terms_version,
          terms_hash: item.terms_hash,
        },
        {
          submit: accept ? 'Принять и подтвердить' : 'Отклонить приглашение',
          danger: !accept,
          notice: `${period(item.terms_snapshot || item)} · ${num((item.terms_snapshot || item).hours_per_week)} часов в неделю`,
          success: accept
            ? 'Приглашение принято. Часы закреплены за проектом.'
            : 'Приглашение отклонено.',
        },
      );
      return;
    }
    if (action === 'invitation.cancel') {
      confirmAction(
        'Отменить приглашение?',
        'Отмена будет доставлена в регион сотрудника. Приглашение останется в истории.',
        action,
        { invitation_id: item.invitation_id },
        { submit: 'Отменить приглашение', danger: true, success: 'Запрос на отмену отправлен.' },
      );
      return;
    }
    if (action === 'terms.replace') {
      const terms = item.terms_snapshot || item;
      showForm(
        'Предложить новые условия',
        'Изменения создадут новую версию предложения сотруднику.',
        [
          field('date_from', 'Начало периода', 'date', inputDate(terms.date_from), {
            required: true,
          }),
          field('date_to', 'Окончание периода', 'date', inputDate(terms.date_to), {
            required: true,
          }),
          field('hours_per_week', 'Часов в неделю', 'number', terms.hours_per_week || 20, {
            required: true,
            min: 0.5,
            max: 40,
            step: 0.5,
          }),
          field('min_experience', 'Опыт от, месяцев', 'number', terms.min_experience || 0, {
            required: true,
            min: 0,
            max: 1200,
            step: 1,
          }),
          await skillsField(terms.competency_ids || []),
        ],
        action,
        { invitation_id: item.invitation_id },
        {
          submit: 'Отправить новые условия',
          notice:
            'Текущее назначение сохраняется до принятия новых условий. Старые часы не освобождаются заранее.',
          success: 'Новые условия направлены сотруднику.',
        },
      );
      return;
    }
    if (action === 'assignment.complete' || action === 'assignment.cancel') {
      const complete = action.endsWith('complete');
      confirmAction(
        complete ? 'Завершить назначение?' : 'Отменить назначение?',
        complete
          ? 'Запрос будет передан в регион сотрудника. После подтверждения завершения можно оставить отзыв.'
          : 'Занятые часы освободятся после обработки отмены в регионе сотрудника.',
        action,
        { invitation_id: item.invitation_id },
        {
          submit: complete ? 'Завершить назначение' : 'Отменить назначение',
          danger: !complete,
          success: 'Запрос отправлен в регион сотрудника.',
        },
      );
      return;
    }
    if (action === 'review.create' || action === 'review.update') {
      const updating = action.endsWith('update');
      showForm(
        updating ? 'Редактировать отзыв' : 'Отзыв о совместной работе',
        '',
        [
          field('rating', 'Оценка', 'select', item.rating || 5, {
            required: true,
            full: true,
            options: [
              { value: 5, label: '5 - Отлично' },
              { value: 4, label: '4 - Хорошо' },
              { value: 3, label: '3 - Удовлетворительно' },
              { value: 2, label: '2 - Ниже ожиданий' },
              { value: 1, label: '1 - Неудовлетворительно' },
            ],
          }),
          field('comment', 'Ваш отзыв', 'textarea', item.comment || '', {
            required: true,
            maxLength: 2000,
            full: true,
            hint: 'От 1 до 2000 символов. Не добавляйте личные контакты.',
            placeholder: 'Какие задачи выполнил сотрудник?',
          }),
        ],
        action,
        updating
          ? { review_id: item.review_id, version: item.version }
          : { invitation_id: item.invitation_id },
        { submit: updating ? 'Сохранить отзыв' : 'Опубликовать отзыв' },
      );
      return;
    }
    if (action === 'competency.create' || action === 'competency.update') {
      const updating = action.endsWith('update');
      showForm(
        updating ? 'Редактировать компетенцию' : 'Новая компетенция',
        'Справочник доступен всем региональным командам.',
        [
          field('name', 'Название', 'text', item.name || '', {
            required: true,
            maxLength: 100,
            full: true,
          }),
          ...(updating
            ? []
            : [
                field('kind', 'Тип', 'select', item.kind || 'SKILL', {
                  required: true,
                  full: true,
                  options: [
                    { value: 'SKILL', label: 'Навык' },
                    { value: 'TOOL', label: 'Инструмент' },
                  ],
                }),
              ]),
          field('description', 'Описание', 'textarea', item.description || '', {
            maxLength: 4000,
            full: true,
          }),
          ...(updating
            ? [
                field(
                  'active',
                  'Доступна для новых профилей и позиций',
                  'checkbox',
                  item.active !== false,
                  { full: true },
                ),
              ]
            : []),
        ],
        action,
        updating ? { competency_id: item.competency_id, version: item.version } : {},
        {
          notice:
            'Изменения распространяются в регионы автоматически. Синхронизация может занять время.',
        },
      );
    }
  }
  const renderers = {
    dashboard: renderDashboard,
    employees: renderEmployees,
    projects: renderProjects,
    invitations: renderInvitations,
    assignments: renderAssignments,
    reviews: renderReviews,
    catalog: renderCatalog,
    analytics: renderAnalytics,
    events: renderEvents,
  };
  const titles = {
    dashboard: 'Обзор',
    employees: 'Сотрудники',
    projects: 'Проекты',
    search: 'Поиск специалистов',
    invitations: 'Приглашения',
    assignments: 'Назначения',
    reviews: 'Отзывы',
    catalog: 'Компетенции',
    analytics: 'Аналитика',
    events: 'История событий',
  };
  function restrictLinks() {
    const access = {
      employees: has('EMPLOYEE', 'EDITOR', 'MANAGER', 'ANALYST'),
      projects: has('MANAGER', 'ANALYST'),
      search: has('MANAGER'),
      invitations: has('EMPLOYEE'),
      assignments: has('EMPLOYEE', 'MANAGER', 'ANALYST'),
      reviews: has('EMPLOYEE', 'MANAGER', 'ANALYST'),
      events: has('EDITOR', 'MANAGER', 'ANALYST'),
      catalog: node === 0 && has('CATALOG_ADMIN'),
      analytics: node === 0 && has('ANALYST'),
    };
    view.querySelectorAll('a[href^="/"]').forEach((link) => {
      const section = link.getAttribute('href').split('/')[1].split('?')[0];
      if (access[section] === false) {
        const text = document.createElement('span');
        text.className = 'muted small';
        text.textContent = link.textContent;
        link.replaceWith(text);
      }
    });
  }
  async function load(showSkeleton = true) {
    const sequence = ++state.sequence;
    const parts = location.pathname.split('/').filter(Boolean);
    const page = parts[0] || 'dashboard';
    document.title = (titles[page] || 'Рабочее пространство') + ' - Cross-Team';
    document.getElementById('breadcrumb').textContent = titles[page] || 'Обзор';
    document.querySelectorAll('[data-route]').forEach((link) => {
      const active = link.dataset.route === (page === 'dashboard' ? '/' : '/' + page);
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (showSkeleton) view.innerHTML = skeleton();
    try {
      if (page === 'search') {
        const params = new URLSearchParams(location.search);
        const shouldSearch = params.has('position_id') || params.has('region_mode');
        const data = shouldSearch ? await api('/api/search?' + params) : null;
        if (sequence !== state.sequence) return;
        state.data = data;
        await renderSearch(data);
        return;
      }
      const detail = parts.length === 3 && ['employees', 'projects'].includes(page);
      const data = await api('/api/' + page + (detail ? '/' + parts[1] + '/' + parts[2] : ''));
      if (sequence !== state.sequence) return;
      state.data = data;
      state.items.clear();
      if (detail) {
        (page === 'employees' ? renderEmployee : renderProject)(data);
      } else {
        (renderers[page] || renderDashboard)(data);
      }
    } catch (error) {
      if (sequence === state.sequence) renderError(error);
    } finally {
      if (sequence === state.sequence) restrictLinks();
    }
  }
  document.addEventListener('click', async (event) => {
    const close = event.target.closest('[data-close]');
    if (close) {
      closeDialog();
      return;
    }
    const mode = event.target.closest('[data-mode]');
    if (mode) {
      state.mode = mode.dataset.mode;
      document.querySelectorAll('[data-mode]').forEach((el) => {
        el.classList.toggle('active', el === mode);
        el.setAttribute('aria-pressed', String(el === mode));
      });
      return;
    }
    const pageButton = event.target.closest('[data-search-page]');
    if (pageButton) {
      await performSearch(Number(pageButton.dataset.searchPage));
      return;
    }
    const listPage = event.target.closest('[data-list-page]');
    if (listPage) {
      state.listPage = Number(listPage.dataset.listPage);
      state.items.clear();
      renderEmployees(state.data);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const item = state.items.get(button.dataset.item) || {};
    button.disabled = true;
    try {
      await dispatch(button.dataset.action, item);
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  let filterTimeout;
  document.addEventListener('input', (event) => {
    if (event.target.id === 'skill-filter') {
      const query = event.target.value.toLowerCase().trim();
      document.querySelectorAll('.filter-competencies .checkbox-chip').forEach((label) => {
        label.hidden = !!query && !label.textContent.toLowerCase().includes(query);
      });
      return;
    }
    if (event.target.id !== 'list-filter') return;
    const input = event.target;
    state.filter = input.value;
    state.listPage = 1;
    clearTimeout(filterTimeout);
    filterTimeout = setTimeout(() => {
      const page = location.pathname.split('/')[1] || 'dashboard';
      const selection = input.selectionStart;
      state.items.clear();
      renderers[page]?.(state.data);
      const next = document.getElementById('list-filter');
      if (next) {
        next.focus();
        next.setSelectionRange(selection, selection);
      }
    }, 160);
  });
  document.addEventListener('submit', (event) => {
    if (event.target.id === 'search-form') {
      event.preventDefault();
      performSearch();
    }
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom
      )
        closeDialog();
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (dialog.querySelector('form')?.dataset.submitting) event.preventDefault();
  });
  const sidebar = document.getElementById('sidebar'),
    scrim = document.getElementById('sidebar-scrim'),
    menu = document.getElementById('menu-toggle');
  function toggleMenu(open) {
    sidebar.classList.toggle('open', open);
    scrim.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
  }
  menu.addEventListener('click', () => toggleMenu(!sidebar.classList.contains('open')));
  scrim.addEventListener('click', () => toggleMenu(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') toggleMenu(false);
  });
  document.getElementById('today').textContent = new Date().toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const roleLabels = {
    EMPLOYEE: 'Сотрудник',
    EDITOR: 'Редактор региона',
    MANAGER: 'Руководитель проекта',
    CATALOG_ADMIN: 'Администратор справочника',
    ANALYST: 'Аналитик',
  };
  document.getElementById('user-role').textContent = roles
    .map((role) => roleLabels[role] || role)
    .join(' · ');
  load();
})();
