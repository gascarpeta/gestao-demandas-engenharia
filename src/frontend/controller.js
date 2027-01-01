// Controla as ações do funcionário no navegador, como abrir telas, pesquisar e salvar demandas.
const Controller = (() => {
  const $ = selector => document.querySelector(selector);
  const windowTemplate = $("#window-template");
  const windows = new Map();
  const windowByElement = new WeakMap();
  let windowId = 0;
  let topLayer = 20;
  const profile = $("#profile");
  const principal = PilotData.principal || null;
  let user = principal || "Coordenador";
  // Mostra o perfil ativo e bloqueia a troca quando o acesso é individual.
  function refreshProfile() {
    profile.innerHTML = View.options(principal ? [principal] : Object.keys(Model.users), user);
    profile.disabled = Boolean(principal);
    if (principal) {
      $(".profile label").textContent = "Perfil autenticado";
      $(".profile small").textContent = "Acesso individual";
    }
  }
  // Guarda as telas, datas, filtros e seleções usadas durante a navegação.
  let page = location.pathname === "/portal" ? "portal" : "dashboard";
  let level = "N1";
  let selectedDay = Model.businessDay(0);
  let month = selectedDay.slice(0, 7);
  let toastTimer;
  let renderedDate;
  let revision = PilotData.revision;
  let operationsRevision = -1;
  let operationsRequest;
  let portalRequest;
  let transferRequest;
  let transferSearchTimer;
  let distributionLevel = "N1";
  let draggedDemand;
  const transferByLevel = new Map(Model.levels.map(name => [name, {
    level: name, checked: new Set(), staged: new Map(), filters: { q: "", owner: "", service: "", priority: "", sort: "date" }, page: 0, previewVersion: 0
  }]));
  let transferSelection = transferByLevel.get(distributionLevel);
  let searchTimer;
  let resultPage = 0;
  const defaultFilters = { query: "", status: "Todos os status", priority: "Todas as prioridades", attention: "" };
  const filters = { ...defaultFilters };
  const defaultKpiFilters = () => ({ service: "", company: "", from: Model.day().slice(0, 7) + "-01", to: Model.day(), mode: "completed" });
  const kpiFilters = defaultKpiFilters();
  let kpiPage = 0;
  let kpiRequest;
  const monitorFilters = { hours: "24", actor: "", kind: "" };
  let monitorPage = 0;
  let monitorRequest;
  let maintenanceRunning = false;
  const isKpi = () => page === "demands" && Model.users[user] === "C";
  const expandedByUser = new Map();
  let trackingGroups = new Map();

  function expandedCompanies() {
    if (!expandedByUser.has(user)) expandedByUser.set(user, new Set());
    return expandedByUser.get(user);
  }

  const normalize = text => String(text).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR");

  async function json(path, signal, options) {
    const response = await fetch(path, { ...options, signal });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    return data;
  }

  // Atualiza os indicadores e o histórico de ocorrências do coordenador.
  async function loadMonitoring() {
    if (page !== "monitoring" || Model.users[user] !== "C" || maintenanceRunning) return;
    monitorRequest?.abort();
    const request = monitorRequest = new AbortController();
    const health = $("#monitor-health"), events = $("#monitor-events");
    if (!health || !events) return;
    const params = new URLSearchParams({ ...monitorFilters, page: monitorPage, user });
    try {
      const data = await json("/api/monitoring?" + params, request.signal);
      if (request !== monitorRequest || !health.isConnected || page !== "monitoring") return;
      monitorPage = data.page;
      health.innerHTML = View.monitoringHealth(data);
      events.innerHTML = View.monitoringEvents(data);
      const maintenance = $("[data-action='monitor-maintenance']");
      if (maintenance) maintenance.disabled = data.health.database !== "online";
    } catch (error) {
      if (error.name === "AbortError" || !health.isConnected) return;
      health.innerHTML = '<div class="monitor-status"><span class="badge red">Sem resposta do servidor</span><small>Nova tentativa em 30 segundos.</small></div>';
      events.innerHTML = '<p class="monitor-empty muted">Não foi possível consultar o histórico no momento.</p>';
      const maintenance = $("[data-action='monitor-maintenance']");
      if (maintenance) maintenance.disabled = true;
    }
  }

  // Aciona a manutenção do banco e apresenta o resultado ao coordenador.
  async function runMaintenance(button) {
    if (maintenanceRunning || page !== "monitoring" || Model.users[user] !== "C") return;
    const result = $("#maintenance-result");
    monitorRequest?.abort();
    maintenanceRunning = true;
    button.disabled = true;
    result.hidden = false;
    result.textContent = "Verificando a saúde do banco e as estatísticas das tabelas…";
    try {
      const data = await json("/api/maintenance", undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user }) });
      if (result.isConnected) result.innerHTML = View.maintenanceResult(data);
    } catch (error) {
      if (result.isConnected) result.textContent = error.message || "Não foi possível executar a manutenção.";
    } finally {
      maintenanceRunning = false;
      if (button.isConnected) button.disabled = false;
      await loadMonitoring();
    }
  }

  // Consulta e exibe os resultados de pesquisa do portal.
  async function portalResults(filtered) {
    portalRequest?.abort();
    const request = portalRequest = new AbortController();
    const params = new URLSearchParams({ q: filters.query.trim(), page: resultPage });
    if (filters.status !== defaultFilters.status) params.set("status", filters.status);
    if (filters.priority !== defaultFilters.priority) params.set("priority", filters.priority);
    const target = $("#results");
    target.setAttribute("aria-busy", "true");
    try {
      const result = await json("/api/portal?" + params, request.signal);
      if (page !== "portal" || request.signal.aborted || !target.isConnected) return;
      resultPage = result.page;
      paintResults(target, View.table(result.rows, filtered), result.total, Math.ceil(result.total / 50));
    } catch (error) {
      if (!request.signal.aborted && target.isConnected) target.textContent = error.message;
    } finally {
      if (!request.signal.aborted) target.removeAttribute("aria-busy");
    }
  }
  // Atualiza o relatório de indicadores conforme os filtros escolhidos.
  async function kpiResults() {
    const target = $("#kpi-results");
    if (!target || !isKpi()) return;
    kpiRequest?.abort();
    const request = kpiRequest = new AbortController();
    const params = new URLSearchParams({ ...kpiFilters, user });
    const url = "/api/kpi?" + params;
    params.set("page", String(kpiPage));
    target.setAttribute("aria-busy", "true");
    try {
      const result = await json("/api/kpi?" + params, request.signal);
      if (!isKpi() || request.signal.aborted || !target.isConnected) return;
      revision = Math.max(revision, result.revision);
      kpiPage = result.page;
      const select = $("#kpi-service");
      select.innerHTML = '<option value="">Todos os serviços</option>' +
        View.options(result.services, result.service);
      select.value = result.service;
      target.innerHTML = View.kpiResults(result, url);
    } catch (error) {
      if (!request.signal.aborted && target.isConnected) target.textContent = error.message;
    } finally {
      if (!request.signal.aborted) target.removeAttribute("aria-busy");
    }
  }

  function paintResults(target, table, total, pages) {
    target.innerHTML = table + `<div class="result-count row" aria-live="polite"><span>${total} ${total === 1 ? "demanda" : "demandas"}</span>
      ${pages > 1 ? `<button data-action="result-page" data-step="-1" ${resultPage === 0 ? "disabled" : ""}>Anterior</button><span>${resultPage + 1} / ${pages}</span><button data-action="result-page" data-step="1" ${resultPage + 1 === pages ? "disabled" : ""}>Próxima</button>` : ""}</div>`;
  }

  // Filtra as pendências e agrupa as demandas dos níveis N1, N2 e N3 por empresa.
  function results() {
    if (isKpi()) return kpiResults();
    clearTimeout(searchTimer);
    const filtered = Object.keys(defaultFilters).some(key => filters[key] !== defaultFilters[key]);
    $("#clear-filters").hidden = !filtered;
    const attention = $("#attention-filter-note");
    if (attention) attention.hidden = !filters.attention;
    if (page === "portal") return portalResults(filtered);
    const query = normalize(filters.query.trim());
    const cnpjQuery = /^[a-z\d./-]+$/.test(query) ? query.replace(/[./-]/g, "") : "";
    const exactId = /^#(\d+)$/.exec(query);
    const today = Model.day();
    const nextWeek = Model.day(7);
    const attentionMatches = {
      today: d => d.ag === today,
      upcoming: d => d.ag > today && d.ag <= nextWeek,
      high: d => d.pri === "Alta",
      unassigned: d => !d.resp
    }[filters.attention];
    const matches = d => {
      const matchesQuery = exactId ? d.id === Number(exactId[1]) :
        normalize([d.id, "#" + d.id, d.serv, d.razao, d.cnpj, d.resp, d.st, d.nivel].join(" ")).includes(query) ||
          (cnpjQuery.length >= 8 && d.cnpj.toLowerCase().replace(/[./-]/g, "").includes(cnpjQuery));
      const matchesStatus = filters.status === defaultFilters.status || Model.statusOf(d, today) === filters.status;
      return matchesQuery && matchesStatus && (filters.priority === "Todas as prioridades" || d.pri === filters.priority) &&
        (!attentionMatches || (d.st === Model.statuses[0] && attentionMatches(d)));
    };
    const groups = Model.dayTracking(user).map(group => ({
      ...group, demands: group.demands.filter(matches)
    })).filter(group => group.demands.length);
    const total = groups.reduce((count, group) => count + group.demands.length, 0);
    const pages = Math.max(1, Math.ceil(groups.length / 50));
    resultPage = Math.min(resultPage, pages - 1);
    const visibleGroups = groups.slice(resultPage * 50, (resultPage + 1) * 50);
    trackingGroups = new Map(visibleGroups.map(group => [group.client.cnpj, group.demands]));
    paintResults($("#results"), View.tracking(visibleGroups, filtered, expandedCompanies()), total, pages);
  }

  // Exibe a tela disponível para o perfil e carrega os dados necessários.
  function render() {
    for (const win of windows.values()) {
      const hidden = win.owner !== user;
      if (win.dialog.hidden === hidden) continue;
      win.dialog.hidden = hidden;
      if (!hidden) win.panel.reposition();
    }
    renderedDate = Model.day();
    if (["staff", "monitoring"].includes(page) && Model.users[user] !== "C") page = "dashboard";
    if (page === "demands" && Model.levels.includes(Model.users[user]) && Model.statuses.slice(1).includes(filters.status)) filters.status = defaultFilters.status;
    $("#today").textContent = View.longDate(renderedDate);
    $("#today").hidden = page === "dashboard";
    $("#location").textContent = View.names[page][0];
    $("#navigation").innerHTML = View.navigation(page, user);
    $("#screen").classList.toggle("home-screen", page === "dashboard");
    if (isKpi()) {
      $("#screen").innerHTML = View.header(page, user) + View.kpi(kpiFilters);
      kpiResults();
      return;
    }
    if (page === "monitoring") {
      $("#screen").innerHTML = View.header(page, user) + View.monitoring(monitorFilters);
      loadMonitoring();
      return;
    }
    if (["demands", "agenda", "team"].includes(page) && operationsRevision !== revision) {
      const screen = $("#screen");
      screen.innerHTML = View.header(page, user) + '<p class="muted" role="status">Carregando dados…</p>';
      loadOperations().then(() => {
        if (["demands", "agenda", "team"].includes(page)) render();
      }).catch(error => notify(error.message, true));
      return;
    }
    const bodies = {
      demands: () => View.register(filters, user),
      portal: () => View.register(filters, user, true),
      staff: () => View.staff(),
      agenda: () => View.agenda(user, selectedDay, month),
      team: () => View.agenda(user, selectedDay, month, Model.users[user] === "C" ? level : Model.users[user])
    };
    $("#screen").innerHTML = page === "dashboard" ? View.dashboard(user) : View.header(page, user) + bodies[page]();
    if (page === "demands" || page === "portal") results();
    else if (page === "staff") showDistribution($("#transfer-form"));
    else updateOpenAgendaCards();
  }

  function remember(push = false, url) {
    const state = { page, user, level, selectedDay, month, filters: { ...filters } };
    if (push) history.pushState(state, "", url);
    else history.replaceState(state, "", url);
  }

  // Mantém o histórico de navegação e abre a tela selecionada no menu.
  function navigate(next, push = page !== next) {
    portalRequest?.abort();
    kpiRequest?.abort();
    monitorRequest?.abort();
    clearTimeout(searchTimer);
    if (next !== page) resultPage = 0;
    page = next;
    remember(push, next === "portal" ? "/portal" : "/");
    render();
    $("#screen h1").focus();
  }

  // Altera o dia selecionado na agenda.
  function selectDay(date) {
    selectedDay = date;
    month = date.slice(0, 7);
    remember();
    render();
  }

  const ownerWindow = node => windowByElement.get(node?.closest(".floating-window"));
  const hasWindows = () => [...windows.values()].some(win => win.owner === user);
  const raise = win => { win.dialog.style.zIndex = ++topLayer; };

  // Destaca na agenda as demandas que possuem uma janela aberta.
  function updateOpenAgendaCards() {
    if (page !== "agenda" && page !== "team") return;
    const key = (id, client, history) => JSON.stringify([String(id ?? ""), client ?? "", history ?? ""]);
    const open = new Set([...windows.values()].filter(win => win.owner === user && win.recordReady && win.dialog.open)
      .map(win => key(win.demandId, win.clientKey, win.historyDate)));
    for (const card of $("#screen").querySelectorAll("[data-calendar-event]")) {
      const marked = open.has(key(card.dataset.id, card.dataset.client, card.dataset.history));
      card.classList.toggle("has-open-window", marked);
      card.querySelector(".agenda-open-tag").hidden = !marked;
    }
  }

  // Abre uma janela independente para cada demanda ou empresa.
  function openWindow(key, source, anchor) {
    key = JSON.stringify([user, key]);
    const existing = windows.get(key);
    if (existing) {
      raise(existing);
      existing.panel.activate();
      return;
    }
    const parent = ownerWindow(source);
    const dialog = windowTemplate.content.firstElementChild.cloneNode(true);
    dialog.id = "window-" + ++windowId;
    document.body.append(dialog);
    const panel = floatingWindow(dialog, anchor, parent?.dialog);
    const win = { dialog, panel, owner: user, source, key };
    windows.set(key, win);
    windowByElement.set(dialog, win);
    dialog.addEventListener("pointerdown", () => raise(win));
    dialog.addEventListener("focusin", () => raise(win));
    raise(win);
    return win;
  }

  // Fecha somente a janela selecionada e devolve o foco ao local adequado.
  function closeWindow(win) {
    if (!win) return;
    const focused = win.dialog.contains(document.activeElement);
    win.request?.abort();
    win.panel.destroy();
    windows.delete(win.key);
    win.dialog.close();
    win.dialog.remove();
    updateOpenAgendaCards();
    if (!focused) return;
    if (win.source?.isConnected && !win.source.closest("[hidden]")) {
      win.source.focus({ preventScroll: true });
      if (document.activeElement === win.source) return;
    }
    const top = [...windows.values()].filter(other => other.owner === user && other.dialog.open)
      .sort((a, b) => Number(b.dialog.style.zIndex) - Number(a.dialog.style.zIndex))[0];
    if (top) top.panel.focus();
    else $("#screen h1")?.focus({ preventScroll: true });
  }

  function paintWindow(win, markup, focus = false, submittedForm) {
    if (!win.dialog.isConnected) return;
    const active = document.activeElement;
    const ownedFocus = win.dialog.contains(active);
    win.panel.render(markup, submittedForm);
    if (!win.dialog.hidden && !win.dialog.contains(document.activeElement) &&
      (ownedFocus || (focus && Number(win.dialog.style.zIndex) === topLayer))) win.panel.focus();
  }

  function notify(message, error = false, win) {
    const body = win?.dialog.querySelector(".dialog-body");
    if (body && win.dialog.isConnected) {
      const status = body.querySelector(".inline-status") || document.createElement("p");
      status.setAttribute("role", error ? "alert" : "status");
      status.className = error ? "inline-status error" : "inline-status";
      status.textContent = message;
      body.prepend(status);
      return;
    }
    $("#message").textContent = message;
    $("#message").classList.toggle("error", error);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $("#message").textContent = ""; }, 4000);
  }

  function report(error, form, win = ownerWindow(form)) {
    const message = error instanceof DOMException ? "Falha ao salvar no navegador. Verifique o armazenamento local." : error.message;
    const target = (form || win?.dialog)?.querySelector(".form-error");
    if (target) target.textContent = message;
    else notify(message, true, win);
  }

  // Carrega e atualiza o conteúdo da janela aberta.
  async function loadWindow(win, focus = false, submittedForm) {
    if (!win.dialog.isConnected) return;
    win.request?.abort();
    const request = win.request = new AbortController();
    try {
      const markup = await win.read(request.signal);
      if (!request.signal.aborted) {
        paintWindow(win, markup, focus, submittedForm);
        if (!win.recordReady && (win.demandId || win.clientKey)) {
          win.recordReady = true;
          updateOpenAgendaCards();
        }
      }
    } catch (error) {
      if (request.signal.aborted) return;
      if (win.dialog.open) report(error, undefined, win);
      else paintWindow(win, View.windowMessage("Atividade indisponível", error.message), focus);
    }
  }

  // Exibe os detalhes da demanda e aplica as permissões de consulta e edição.
  function showDemand(id, historyDate, anchor, source) {
    const context = page;
    const owner = user;
    const readOnly = context === "portal" || context === "staff" || isKpi();
    const occurrence = anchor ? selectedDay : Model.day();
    const agendaDate = anchor && anchor.dataset.queued !== "true" ? selectedDay : null;
    const win = openWindow(["demand", id, historyDate, agendaDate, readOnly], source, anchor);
    if (!win) return;
    win.demandId = id;
    win.historyDate = historyDate;
    win.read = async signal => {
      const d = await json("/api/demand?id=" + id, signal);
      const directlyVisible = Model.users[owner] === "C" || d.n1 === owner || d.resp === owner;
      return View.details(d, owner, historyDate, agendaDate, occurrence, readOnly || (context === "demands" && !directlyVisible));
    };
    return loadWindow(win, true);
  }

  // Abre a janela de prospecção e consulta os dados da empresa.
  function showClient(cnpj, historyDate, anchor, source) {
    const owner = user;
    const occurrence = page === "team" || page === "agenda" ? selectedDay : Model.day();
    const agendaDate = anchor && anchor.dataset.queued !== "true" ? selectedDay : null;
    const win = openWindow(["client", cnpj, historyDate, occurrence], source, anchor);
    if (!win) return;
    win.clientKey = cnpj;
    win.historyDate = historyDate;
    win.read = async signal => {
      const record = await json("/api/client?cnpj=" + encodeURIComponent(cnpj), signal);
      const client = { ...record, rasc: Model.client(cnpj, owner)?.rasc ?? record.rasc };
      return View.clientDetail(client, owner, historyDate, agendaDate, occurrence);
    };
    return loadWindow(win, true);
  }

  // Atualiza as janelas relacionadas quando uma demanda é modificada.
  function refreshRecords(owner, { id, cnpj }, submittedForm) {
    return Promise.all([...windows.values()].filter(win => win.owner === owner &&
      ((id && win.demandId === id) || (cnpj && win.clientKey === cnpj)))
      .map(win => loadWindow(win, false, submittedForm)));
  }

  function completeWindow(win, title, message) {
    if (!win.dialog.isConnected) return;
    windows.delete(win.key);
    win.key = win.dialog.id;
    windows.set(win.key, win);
    paintWindow(win, View.windowMessage(title, message));
  }

  // Mantém os dados exibidos sincronizados com a versão atual da base.
  function updateSnapshot(snapshot, operations = false) {
    if (snapshot.revision < revision) return;
    revision = snapshot.revision;
    Model.replaceState(snapshot.state);
    operationsRevision = operations ? revision : -1;
    refreshProfile();
  }
  function loadOperations() {
    if (!operationsRequest) {
      operationsRequest = json("/api/operations").then(data => updateSnapshot(data, true))
        .finally(() => { operationsRequest = null; });
    }
    return operationsRequest;
  }
  // Envia uma operação ao servidor e atualiza as informações após a confirmação.
  async function save(method, ...args) {
    const response = await fetch("/api/action", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, args, revision })
    });
    const data = await response.json();
    if (response.status === 409) {
      if (page === "staff") updateSnapshot(await json("/api/meta"));
      else await loadOperations();
    }
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    revision = Math.max(revision, data.revision);
    if (page === "staff") updateSnapshot(await json("/api/meta"));
    else {
      await loadOperations();
      if (operationsRevision !== revision) await loadOperations();
    }
    return data.result;
  }

  const transferTasks = form => [...form.querySelectorAll('[name="task"]')];

  // Atualiza a quantidade de demandas selecionadas para distribuição.
  function updateTransferSelection(form) {
    const { checked, staged, total } = transferSelection;
    const tasks = transferTasks(form);
    let onPage = 0;
    for (const task of tasks) {
      task.checked = checked.has(Number(task.value));
      if (task.checked) onPage++;
    }
    const main = form.elements.selectPage;
    if (main) {
      main.checked = onPage === tasks.length;
      main.indeterminate = onPage > 0 && onPage < tasks.length;
    }
    const output = form.querySelector("#transfer-count");
    const text = `${checked.size} selecionadas · ${total ?? 0} no filtro${staged.size ? ` · ${staged.size} no plano` : ""}`;
    if (output.textContent !== text) output.textContent = text;
    form.querySelector('[data-action="distribution-all"]').disabled = !total;
    form.querySelector('[data-action="distribution-clear"]').disabled = !checked.size;
    form.querySelector('[data-action="distribution-auto"]').disabled = !checked.size && !total && !staged.size;
    form.querySelector("#distribution-auto-scope").textContent = checked.size
      ? `A distribuição automática considera as ${checked.size} demandas selecionadas${staged.size ? " e as atribuições manuais do plano" : ""}.`
      : `Sem seleção manual, a distribuição automática considera todas as ${total ?? 0} demandas do filtro${staged.size ? " e as atribuições manuais do plano" : ""}.`;
    form.querySelector('[data-action="distribution-preview"]').disabled = !staged.size;
    form.querySelector('[data-action="distribution-reset"]').disabled = !staged.size;
  }

  function closeReview(form) {
    transferSelection.previewVersion++;
    transferSelection.review = null;
    const review = form.querySelector("#distribution-review");
    review.hidden = true;
    review.replaceChildren();
  }

  function clearTransferSelection(form) {
    transferSelection.checked.clear();
    transferSelection.anchor = null;
    closeReview(form);
    updateTransferSelection(form);
  }

  function selectTransferTasks(form, tasks, checked) {
    const selection = transferSelection.checked;
    let changed = false;
    for (const task of tasks) {
      const id = Number(task.value);
      const selected = typeof checked === "boolean" ? checked : checked.has(task);
      changed ||= selected !== selection.has(id);
      if (selected) selection.add(id);
      else selection.delete(id);
    }
    if (changed) closeReview(form);
    updateTransferSelection(form);
  }

  transferMarquee($("#screen"), (form, tasks, checked) => {
    transferSelection.anchor = null;
    selectTransferTasks(form, tasks, checked);
  });

  function selectTransferRange(input, checked) {
    const tasks = transferTasks(input.form);
    const start = tasks.indexOf(transferSelection.anchor);
    const end = tasks.indexOf(input);
    const from = start === -1 ? end : start;
    selectTransferTasks(input.form, tasks.slice(Math.min(from, end), Math.max(from, end) + 1), checked);
    transferSelection.anchor = input;
  }

  // Mostra a área de distribuição de demandas do nível escolhido.
  function showDistribution(form) {
    transferSelection = transferByLevel.get(distributionLevel);
    for (const button of form.querySelectorAll("[data-level-choice]")) {
      button.setAttribute("aria-pressed", String(button.dataset.levelChoice === distributionLevel));
    }
    form.elements.owner.innerHTML = '<option value="">Todos os responsáveis</option><option value="__unassigned__">Sem responsável / aguardando distribuição</option>' +
      View.options(Model.people(distributionLevel));
    form.elements.service.innerHTML = '<option value="">Todos os serviços</option>' + View.options(transferSelection.result?.services || []);
    for (const [name, value] of Object.entries(transferSelection.filters)) form.elements[name].value = value;
    form.querySelector("#transfer-rows").textContent = "Carregando demandas…";
    form.querySelector("#distribution-people").replaceChildren();
    form.querySelector("#distribution-history").hidden = true;
    form.querySelector('[data-action="distribution-history"]').setAttribute("aria-expanded", "false");
    form.querySelector('[data-action="distribution-undo"]').hidden = true;
    paintDistribution(form);
    loadTransferPage(form, transferSelection.page);
  }

  function paintDistribution(form, result) {
    const staff = form.querySelector("#distribution-people");
    if (result) {
      transferSelection.result = result;
      transferSelection.page = result.page;
      transferSelection.total = result.total;
    }
    if (transferSelection.result) {
      const data = transferSelection.result;
      const serviceOptions = [...new Set([...data.services, ...(transferSelection.filters.service ? [transferSelection.filters.service] : [])])];
      form.elements.service.innerHTML = '<option value="">Todos os serviços</option>' + View.options(serviceOptions, transferSelection.filters.service);
      form.elements.service.value = transferSelection.filters.service;
      form.querySelector("#distribution-overview").innerHTML = `<div><strong>${data.totalLevel.toLocaleString("pt-BR")}</strong><span>Demandas em aberto no nível</span></div>
        <button type="button" data-action="distribution-unassigned" aria-pressed="${transferSelection.filters.owner === "__unassigned__"}"><strong>${data.unassigned.toLocaleString("pt-BR")}</strong><span>Aguardando distribuição →</span></button>
        <div><strong>${data.team.length}</strong><span>Colaboradores</span></div>`;
      transferSelection.anchor = null;
      form.querySelector("#transfer-rows").innerHTML = View.transferRows(data, transferSelection.staged);
      staff.innerHTML = View.distributionPeople(data.team, transferSelection.staged);
      form.querySelector('[data-action="distribution-undo"]').hidden = !data.undo;
    }
    updateTransferSelection(form);
  }

  const transferParams = (selection, extra) => new URLSearchParams({ level: selection.level, ...selection.filters, ...extra });

  // Carrega uma página de demandas com os filtros de distribuição.
  async function loadTransferPage(form, pageNumber = 0) {
    transferRequest?.abort();
    const request = transferRequest = new AbortController();
    const selection = transferSelection;
    const rows = form.querySelector("#transfer-rows");
    rows.setAttribute("aria-busy", "true");
    try {
      const result = await json("/api/distribution?" + transferParams(selection, { page: pageNumber }), request.signal);
      if (request.signal.aborted || !form.isConnected || transferSelection !== selection) return;
      paintDistribution(form, result);
    } catch (error) {
      if (!request.signal.aborted && form.isConnected) report(error, form);
    } finally {
      if (!request.signal.aborted) rows.removeAttribute("aria-busy");
    }
  }

  // Prepara as atribuições selecionadas antes de confirmar.
  function stageDistribution(form, name, ids = transferSelection.checked) {
    if (form.dataset.saving || !ids.size || !transferSelection.result?.team.some(employee => employee.name === name)) return;
    closeReview(form);
    for (const id of ids) transferSelection.staged.set(id, name);
    for (const id of ids) transferSelection.checked.delete(id);
    paintDistribution(form);
  }

  async function distributionCall(method, args, expected) {
    return json("/api/action", undefined, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, args, revision: expected })
    });
  }

  // Solicita a prévia do balanceamento ou da distribuição manual.
  async function reviewDistribution(form, automatic) {
    const selection = transferSelection;
    if (!selection.result) return;
    closeReview(form);
    const version = selection.previewVersion;
    const assignments = [...selection.staged].map(([id, to]) => ({ id, to }));
    let automaticIds = automatic ? [...selection.checked] : [];
    if (automatic && !automaticIds.length) {
      const query = transferParams(selection, { mode: "ids" }).toString();
      const result = await json("/api/distribution?" + query);
      if (!form.isConnected || selection !== transferSelection || version !== selection.previewVersion ||
        query !== transferParams(selection, { mode: "ids" }).toString()) return;
      if (result.revision !== selection.result.revision) {
        await loadTransferPage(form, selection.page);
        throw new Error("A distribuição foi atualizada. Confira a carga atual antes de gerar uma nova prévia.");
      }
      automaticIds = result.ids;
    }
    const ids = [...new Set([...selection.staged.keys(), ...automaticIds])];
    const data = await distributionCall("distributionPlan", [{ level: selection.level, ids, assignments, automatic }, user], selection.result.revision);
    if (!form.isConnected || selection !== transferSelection || version !== selection.previewVersion) return;
    selection.review = { revision: data.revision, moves: data.result.moves };
    const review = form.querySelector("#distribution-review");
    review.innerHTML = View.distributionReview(data.result, automatic);
    review.hidden = false;
    review.querySelector("h3").focus();
  }
  async function loadDistributionHistory(form, requestedPage = 0) {
    const section = form.querySelector("#distribution-history");
    const selectedLevel = transferSelection.level;
    section.hidden = false;
    section.textContent = "Carregando histórico…";
    const params = new URLSearchParams({ level: selectedLevel, user, mode: "history", page: requestedPage });
    const data = await json("/api/distribution?" + params);
    if (!section.isConnected || section.hidden || selectedLevel !== transferSelection.level) return;
    section.dataset.page = data.page;
    section.innerHTML = View.distributionHistory(data);
    section.querySelector("h3").focus();
  }

  // Confirma ou desfaz uma distribuição autorizada pelo coordenador.
  async function commitDistribution(button, undo = false) {
    const form = button.form;
    const selection = transferSelection;
    if (!selection.review || form.dataset.saving) return;
    const { revision: expected, moves } = selection.review;
    form.dataset.saving = "true";
    form.inert = true;
    button.disabled = true;
    try {
      const assignments = moves?.map(({ id, to }) => ({ id, to }));
      const result = await distributionCall(undo ? "undoDistribution" : "applyDistribution",
        undo ? [selection.level, user] : [{ level: selection.level, assignments }, user], expected);
      selection.review = null;
      for (const move of moves || []) {
        selection.checked.delete(move.id);
        selection.staged.delete(move.id);
      }
      updateSnapshot(await json("/api/meta"));
      if (form.isConnected && selection === transferSelection) {
        closeReview(form);
        await loadTransferPage(form, selection.page);
        if (!form.querySelector("#distribution-history").hidden) await loadDistributionHistory(form);
      }
      notify(undo ? `Distribuição desfeita para ${result.result} demandas.` : `${result.result} demandas redistribuídas.`);
    } catch (error) {
      if (error.status === 409 && form.isConnected && selection === transferSelection) {
        closeReview(form);
        await loadTransferPage(form, selection.page);
      }
      throw error;
    } finally { delete form.dataset.saving; form.inert = false; button.disabled = false; }
  }

  // Relaciona os botões e comandos da interface às respectivas ações.
  const actions = {
    "monitor-refresh"() { return loadMonitoring(); },
    "monitor-maintenance"(button) { return runMaintenance(button); },
    "monitor-page"(button) { monitorPage += Number(button.dataset.step); return loadMonitoring(); },
    "kpi-reset"() {
      Object.assign(kpiFilters, defaultKpiFilters());
      kpiPage = 0;
      render();
    },
    async "kpi-page"(button) {
      kpiPage += Number(button.dataset.step);
      await kpiResults();
    },
    async "kpi-service"(button) {
      kpiFilters.service = button.dataset.service;
      $("#kpi-service").value = kpiFilters.service;
      kpiPage = 0;
      await kpiResults();
    },
    "overview-portal"() {
      Object.assign(filters, defaultFilters);
      navigate("portal");
    },
    "distribution-level"(button) {
      if (button.form.dataset.saving || distributionLevel === button.dataset.levelChoice) return;
      clearTimeout(transferSearchTimer);
      closeReview(button.form);
      distributionLevel = button.dataset.levelChoice;
      showDistribution(button.form);
    },
    async "distribution-all"(button) {
      const form = button.form;
      const selection = transferSelection;
      const version = selection.previewVersion;
      const query = transferParams(selection, { mode: "ids" }).toString();
      const result = await json("/api/distribution?" + query);
      if (!form.isConnected || selection !== transferSelection || version !== selection.previewVersion || query !== transferParams(selection, { mode: "ids" }).toString()) return;
      for (const id of result.ids) selection.checked.add(id);
      closeReview(form);
      updateTransferSelection(form);
    },
    "distribution-clear"(button) { clearTransferSelection(button.form); },
    "distribution-assign"(button) { stageDistribution(button.form, button.dataset.assignee); },
    "distribution-remove"(button) {
      transferSelection.staged.delete(Number(button.dataset.task));
      closeReview(button.form);
      paintDistribution(button.form);
    },
    "distribution-reset"(button) {
      transferSelection.staged.clear();
      closeReview(button.form);
      paintDistribution(button.form);
    },
    "distribution-auto"(button) { return reviewDistribution(button.form, true); },
    "distribution-unassigned"(button) {
      const owner = transferSelection.filters.owner === "__unassigned__" ? "" : "__unassigned__";
      transferSelection.filters.owner = owner;
      button.form.elements.owner.value = owner;
      closeReview(button.form);
      return loadTransferPage(button.form);
    },
    "distribution-history"(button) {
      const section = button.form.querySelector("#distribution-history");
      const show = section.hidden;
      button.setAttribute("aria-expanded", String(show));
      section.hidden = !show;
      if (show) return loadDistributionHistory(button.form);
    },
    "distribution-history-page"(button) {
      return loadDistributionHistory(button.form, Number(button.form.querySelector("#distribution-history").dataset.page) + Number(button.dataset.step));
    },
    "distribution-preview"(button) { return reviewDistribution(button.form, false); },
    "distribution-confirm"(button) { return commitDistribution(button); },
    "distribution-cancel"(button) { closeReview(button.form); },
    "distribution-undo"(button) {
      closeReview(button.form);
      transferSelection.review = { revision: transferSelection.result.revision };
      const review = button.form.querySelector("#distribution-review");
      review.innerHTML = '<h3 tabindex="-1">Desfazer a última distribuição deste nível?</h3><p class="muted">As demandas voltarão aos responsáveis anteriores se nenhuma tiver sido alterada depois.</p><div class="row"><button type="button" class="primary" data-action="distribution-confirm-undo">Confirmar reversão</button><button type="button" data-action="distribution-cancel">Cancelar</button></div>';
      review.hidden = false;
      review.querySelector("h3").focus();
    },
    "distribution-confirm-undo"(button) { return commitDistribution(button, true); },
    async "transfer-page"(button) {
      const { form } = button;
      await loadTransferPage(form, transferSelection.page + Number(button.dataset.step));
      if (form.isConnected) form.querySelector('#transfer-rows button:not(:disabled)')?.focus();
    },
    async "result-page"(button) {
      resultPage += Number(button.dataset.step);
      await results();
      $("#results .result-count button:not(:disabled)")?.focus();
    },
    "toggle-company"(button) {
      const company = button.dataset.company;
      const companies = expandedCompanies();
      const expanded = !companies.delete(company);
      if (expanded) companies.add(company);
      button.setAttribute("aria-expanded", String(expanded));
      const rows = document.getElementById(button.getAttribute("aria-controls"));
      rows.hidden = !expanded;
      if (expanded) rows.innerHTML = View.demandRows(trackingGroups.get(company) || []);
      else rows.replaceChildren();
    },
    create(button) {
      if (Model.users[user] !== "N1") return;
      const client = Model.client(button.dataset.clientKey);
      const win = openWindow(["create", client?.cnpj], button);
      if (win) paintWindow(win, View.edit(null, client, user), true);
    },
    close(button) { closeWindow(ownerWindow(button)); },
    "clear-filters"() {
      resultPage = 0;
      Object.assign(filters, defaultFilters);
      $("#search").value = filters.query;
      $("#status-filter").value = filters.status;
      $("#priority-filter").value = filters.priority;
      remember();
      results();
      $("#search").focus();
    },
    "show-next-date"(button) {
      const target = button.dataset.targetDay;
      selectDay(Model.nextBusinessDay(target));
    },
    async edit(button) {
      const id = Number(button.dataset.key);
      const win = openWindow(["edit", id], button);
      if (!win) return;
      win.read = async signal => {
        const demand = await json("/api/demand?id=" + id, signal);
        if (!Model.canEdit(win.owner, demand)) throw new Error("Este perfil não pode editar a demanda.");
        return View.edit(demand, null, win.owner);
      };
      await loadWindow(win, true);
    },
    "confirm-delete"(button) {
      const demand = Model.demand(Number(button.dataset.key));
      if (!demand || !Model.canEdit(user, demand)) return;
      const win = openWindow(["archive", demand.id], button);
      if (win) paintWindow(win, View.confirmDelete({ ...demand, revision: Number(button.dataset.revision) }), true);
    },
    async delete(button) {
      button.disabled = true;
      const win = ownerWindow(button);
      const id = Number(button.dataset.key);
      const cnpj = Model.demand(id)?.cnpj;
      try {
        await save("remove", id, win.owner, Number(button.dataset.revision));
        render();
        completeWindow(win, "Arquivar demanda", "Demanda arquivada.");
        await refreshRecords(win.owner, { id, cnpj });
      } finally {
        button.disabled = false;
      }
    }
  };

  // Controla os cliques no menu, nos botões e nas demandas.
  document.addEventListener("click", async event => {
    const input = event.target;
    if (event.shiftKey && input.name === "task" && input.form?.id === "transfer-form") {
      selectTransferRange(input, input.checked);
      return;
    }
    if (page === "staff" && input.closest("#screen") &&
      !input.closest("#transfer-form, button, input, select, textarea, label, a, summary") &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      const form = $("#transfer-form");
      if (form && !form.dataset.saving && transferSelection.checked.size) {
        clearTransferSelection(form);
      }
    }
    const button = event.target.closest("button");
    if (!button) {
      const card = input.closest(".distribution-person");
      if (card) stageDistribution(card.closest("form"), card.dataset.assignee);
      return;
    }
    const { page: next, action, id, client, level: nextLevel, offset: shift, filter, history: historyDate, date, month: monthShift } = button.dataset;
    const anchor = button.hasAttribute("data-calendar-event") ? button : null;
    try {
      if (button.form?.id === "transfer-form") button.form.querySelector(".form-error").textContent = "";
      if (next) navigate(next);
      if (action) await actions[action](button);
      if (id) await showDemand(Number(id), historyDate, anchor, button);
      if (client) await showClient(client, historyDate, anchor, button);
      if (nextLevel) { level = nextLevel; remember(); render(); $("#screen [data-level='" + level + "']").focus(); }
      if (shift !== undefined) {
        selectDay(Number(shift) ? Model.moveBusinessDay(selectedDay, Number(shift)) : Model.businessDay(0));
        $("#screen [data-offset='" + shift + "']").focus();
      }
      if (date) { selectDay(date); $("#screen [data-date='" + date + "']").focus(); }
      if (monthShift) {
        const cursor = new Date(month + "-01T12:00:00");
        cursor.setMonth(cursor.getMonth() + Number(monthShift));
        month = cursor.toLocaleDateString("sv-SE").slice(0, 7);
        remember();
        render();
        $("#screen [data-month='" + monthShift + "']").focus();
      }
      if (filter !== undefined) {
        Object.assign(filters, defaultFilters, { status: filter || defaultFilters.status, attention: button.dataset.attention || "" });
        navigate("demands");
      }
    } catch (error) {
      if (button.form?.id === "transfer-form") {
        button.form.querySelector(".form-error").textContent = error.message;
        if (error.status === 409) loadTransferPage(button.form, transferSelection.page);
      } else report(error, undefined, ownerWindow(button));
    }
  });

  document.addEventListener("keydown", event => {
    const input = event.target;
    if (event.key === " " && event.shiftKey && input.name === "task" && input.form?.id === "transfer-form") {
      event.preventDefault();
      if (!event.repeat) selectTransferRange(input, !input.checked);
    }
  });

  document.addEventListener("input", event => {
    const input = event.target;
    if (input.form?.id === "transfer-form" && input.name === "q") {
      transferSelection.filters.q = input.value;
      closeReview(input.form);
      transferRequest?.abort();
      clearTimeout(transferSearchTimer);
      transferSearchTimer = setTimeout(() => {
        if (input.isConnected) loadTransferPage(input.form);
      }, 160);
    }
    if (event.target.id === "search") {
      resultPage = 0;
      filters.query = event.target.value;
      remember();
      if (page === "portal") {
        portalRequest?.abort();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(results, 170);
      } else results();
    }
    if (event.target.name === "analysis") {
      try {
        const { client, date } = event.target.form.dataset;
        Model.saveDraft(client, ownerWindow(event.target).owner, event.target.value, date);
        event.target.form.querySelector(".form-error").textContent = "";
      } catch (error) { report(error, event.target.form); }
    }
  });

  document.addEventListener("invalid", event => {
    const form = event.target.form;
    if (form?.dataset.windowForm !== "demand-form") return;
    const missingClient = !form.elements.razao.value.trim() || !form.elements.cnpj.value.trim();
    form.querySelector(".form-error").textContent = missingClient
      ? "Preencha a razão social e o CNPJ da empresa."
      : "Confira os campos obrigatórios e o formato dos dados.";
  }, true);

  document.addEventListener("change", event => {
    const input = event.target;
    if (input.form?.id === "transfer-form") {
      const form = input.form;
      if (input.name === "task") {
        transferSelection.anchor = input;
        selectTransferTasks(form, [input], input.checked);
      } else if (input.name === "selectPage") {
        transferSelection.anchor = null;
        selectTransferTasks(form, transferTasks(form), input.checked);
      } else if (["owner", "service", "priority", "sort"].includes(input.name)) {
        transferSelection.filters[input.name] = input.value;
        closeReview(form);
        clearTimeout(transferSearchTimer);
        loadTransferPage(form);
      }
      return;
    }
    if (input === profile) {
      if (principal) { profile.value = principal; return; }
      user = profile.value;
      Object.assign(filters, defaultFilters);
      navigate("dashboard", true);
    }
    if (input.hasAttribute("data-monitor-filter")) {
      monitorFilters[input.id.slice("monitor-".length)] = input.value;
      monitorPage = 0;
      loadMonitoring();
    }
    if (input.id === "status-filter") { resultPage = 0; filters.status = input.value; remember(); results(); }
    if (input.id === "priority-filter") { resultPage = 0; filters.priority = input.value; remember(); results(); }
    if (input.form?.dataset.windowForm === "demand-form" && ["service", "nivel"].includes(input.name)) {
      const fields = input.form.elements;
      if (input.name === "service") {
        const rule = Model.serviceRule(input.value);
        const other = input.value === "other";
        input.form.querySelector('[id$="-custom-service"]').hidden = !other;
        fields.serv.required = other;
        fields.serv.disabled = !other;
        fields.nivel.disabled = fields.pri.disabled = Boolean(rule);
        input.form.querySelector('[id$="-service-rule"]').hidden = !rule;
        if (rule) {
          fields.nivel.value = rule.nivel;
          fields.pri.value = rule.pri;
        }
      }
      if (fields.resp) fields.resp.innerHTML = View.options(Model.people(fields.nivel.value), fields.resp.value);
    }
  });

  document.addEventListener("submit", async event => {
    const form = event.target;
    // Identifica o tipo de formulário aberto na janela e processa seu envio.
    const kind = form.dataset.windowForm;
    if (!kind) return;
    event.preventDefault();
    const win = ownerWindow(form);
    if (form.dataset.saving) return;
    form.dataset.saving = "true";
    form.setAttribute("aria-busy", "true");
    const submitter = event.submitter;
    if (submitter) {
      submitter.disabled = true;
      submitter.classList.add("is-saving");
    }
    const fields = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
    const id = Number(form.dataset.id);
    const actor = win.owner;
    try {
      if (kind === "demand-form") {
        if (fields.service !== "other") fields.serv = fields.service;
        await save("saveDemand", fields, actor, id, Number(form.dataset.revision));
        render();
        completeWindow(win, id ? "Editar demanda" : "Nova demanda", id ? "Demanda atualizada." : "Demanda criada.");
        await refreshRecords(actor, { id, cnpj: form.dataset.origin || fields.cnpj });
      }
      if (kind === "note-form") {
        const action = event.submitter?.value || "note";
        const next = await save("work", id, actor, action, fields.nota, form.dataset.date, form.dataset.occurrence, Number(form.dataset.revision));
        render();
        await refreshRecords(actor, { id, cnpj: Model.demand(id)?.cnpj }, form);
        notify(next ? "Retorno previsto a partir de " + View.longDate(next) + "." :
          { note: "Anotação salva.", finish: "Demanda concluída.", reopen: "Demanda reaberta." }[action], false, win);
      }
      if (kind === "client-form") {
        await save("prospect", form.dataset.client, actor, fields.analysis, form.dataset.date, form.dataset.occurrence, Number(form.dataset.revision));
        Model.clearDraft(form.dataset.client);
        const next = Model.client(form.dataset.client, actor).prox;
        render();
        await refreshRecords(actor, { cnpj: form.dataset.client }, form);
        notify("Próxima prospecção prevista para " + View.longDate(next) + ".", false, win);
      }
      if (kind === "schedule-form") {
        await save("reschedule", { id, cnpj: form.dataset.client, date: fields.date, expectedDate: form.dataset.date, note: fields.note,
          expectedRevision: Number(form.dataset.revision) }, actor);
        if (page === "team" || page === "agenda") selectDay(fields.date);
        else render();
        await refreshRecords(actor, { id, cnpj: form.dataset.client }, form);
        notify("Nova data salva no calendário.", false, win);
      }
    } catch (error) { report(error, form, win); }
    finally {
      delete form.dataset.saving;
      form.removeAttribute("aria-busy");
      if (submitter) {
        submitter.disabled = false;
        submitter.classList.remove("is-saving");
      }
    }
  });

  document.addEventListener("submit", async event => {
    const form = event.target;
    // Processa os filtros do relatório; os demais formulários gerenciam funcionários e planilha.
    if (form.id === "kpi-form") {
      event.preventDefault();
      Object.assign(kpiFilters, Object.fromEntries(new FormData(form)));
      kpiPage = 0;
      await kpiResults();
      return;
    }
    if (form.id === "transfer-form") { event.preventDefault(); return; }
    if (!["employee-form", "sheet-form"].includes(form.id)) return;
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = "true";
    const data = new FormData(form);
    const fields = Object.fromEntries(data);
    try {
      const result = form.id === "employee-form"
        ? await save("addEmployee", fields, user)
        : await save("importSheet", await fields.sheet.text(), user);
      render();
      notify(form.id === "employee-form" ? "Perfil cadastrado." : result + " demandas atualizadas.");
    } catch (error) {
      form.querySelector(".form-error").textContent = error.message;
    }
    finally {
      delete form.dataset.saving;
    }
  });
  function clearDistributionDrag() {
    draggedDemand?.form.classList.remove("is-distribution-dragging");
    draggedDemand?.form.querySelector(".is-drop-target")?.classList.remove("is-drop-target");
    draggedDemand = null;
  }
  document.addEventListener("dragstart", event => {
    const grip = event.target.closest("[data-drag-task]");
    if (!grip) return;
    const id = Number(grip.dataset.dragTask);
    const ids = transferSelection.checked.has(id) ? new Set(transferSelection.checked) : new Set([id]);
    const form = grip.closest("form");
    draggedDemand = { ids, form, selection: transferSelection };
    event.dataTransfer.setData("text/plain", ids.size === 1 ? `Demanda #${id}` : `${ids.size} demandas`);
    event.dataTransfer.effectAllowed = "move";
    form.classList.add("is-distribution-dragging");
  });
  document.addEventListener("dragover", event => {
    if (!draggedDemand || draggedDemand.selection !== transferSelection) return;
    const card = event.target.closest(".distribution-person");
    const previous = draggedDemand.form.querySelector(".is-drop-target");
    if (previous !== card) previous?.classList.remove("is-drop-target");
    if (!card || !draggedDemand.form.contains(card)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    card.classList.add("is-drop-target");
  });
  document.addEventListener("drop", event => {
    const card = event.target.closest(".distribution-person");
    if (!draggedDemand || !card || !draggedDemand.form.contains(card) || draggedDemand.selection !== transferSelection) return;
    event.preventDefault();
    const { form, ids } = draggedDemand;
    clearDistributionDrag();
    stageDistribution(form, card.dataset.assignee, ids);
  });
  document.addEventListener("dragend", clearDistributionDrag);
  let refreshingShared = false;
  // Consulta alterações feitas por outras sessões sem interromper a edição em andamento.
  async function refreshShared() {
    if (page === "monitoring") return;
    if (refreshingShared || document.hidden || hasWindows() || page === "staff") return;
    refreshingShared = true;
    try {
      const response = await fetch("/api/revision");
      if ((await response.json()).revision <= revision || hasWindows() || page === "staff") return;
      if (isKpi()) {
        await kpiResults();
        return;
      }
      if (page === "portal" || page === "dashboard") {
        updateSnapshot(await json("/api/meta"));
        if (page === "portal" && !hasWindows()) await results();
        else if (page === "dashboard" && !hasWindows()) render();
        return;
      }
      await loadOperations();
      if (hasWindows() || page === "staff") return;
      if (page === "demands" || page === "portal") results();
      else render();
    } catch { /* A failed refresh will retry on the next interval. */ }
    finally { refreshingShared = false; }
  }
  setInterval(refreshShared, 8000);
  setInterval(() => {
    if (page === "monitoring" && !document.hidden) loadMonitoring();
  }, 30000);
  function refreshDate() {
    if (Model.day() !== renderedDate) render();
  }
  document.addEventListener("visibilitychange", () => {
    refreshDate();
    if (!document.hidden) {
      if (page === "monitoring") loadMonitoring();
      else refreshShared();
    }
  });
  setInterval(refreshDate, 30000);

  function restore(state) {
    if (!state || !Object.hasOwn(View.names, state.page) || !Object.hasOwn(Model.users, state.user) ||
      (principal && state.user !== principal)) return false;
    ({ page, user, level, selectedDay, month } = state);
    Object.assign(filters, defaultFilters, state.filters);
    profile.value = user;
    return true;
  }
  window.addEventListener("popstate", event => {
    portalRequest?.abort();
    kpiRequest?.abort();
    clearTimeout(searchTimer);
    if (!restore(event.state)) return;
    render();
    $("#screen h1").focus();
  });
  refreshProfile();
  if (!restore(history.state)) remember();
  render();
})();

// Permite selecionar várias demandas arrastando o mouse sobre as linhas.
function transferMarquee(screen, update) {
  let drag;
  let frame;
  const edge = 48;

  function paint(allowScroll = true) {
    frame = undefined;
    if (!drag?.box) return;
    const { body, wrapper, tasks, original, toggle, startX, startY, x, y, box } = drag;
    if (!body.isConnected) { finish(); return; }

    const bodyRect = body.getBoundingClientRect();
    const wrapRect = wrapper.getBoundingClientRect();
    const anchorY = startY - window.scrollY;
    const left = Math.max(wrapRect.left, Math.min(startX, x));
    const right = Math.min(wrapRect.right, Math.max(startX, x));
    const top = Math.max(bodyRect.top, Math.min(anchorY, y));
    const bottom = Math.min(bodyRect.bottom, Math.max(anchorY, y));
    const selected = new Set();
    for (const input of tasks) {
      const row = input.closest("tr").getBoundingClientRect();
      const intersects = right >= left && bottom >= top && right >= row.left && left <= row.right &&
        bottom > row.top && top < row.bottom;
      if (toggle ? original.has(input) !== intersects : intersects) selected.add(input);
    }
    Object.assign(box.style, {
      left: `${left}px`, top: `${top}px`,
      width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px`
    });
    update(drag.form, tasks, selected);

    const viewport = document.documentElement.clientHeight;
    const delta = y < edge && bodyRect.top < 0 ? -Math.min(22, (edge - y) / 3)
      : y > viewport - edge && bodyRect.bottom > viewport ? Math.min(22, (y - viewport + edge) / 3) : 0;
    if (allowScroll && delta) {
      const previous = window.scrollY;
      window.scrollBy(0, delta);
      if (window.scrollY !== previous) frame = requestAnimationFrame(paint);
    }
  }

  function finish(cancel = false) {
    if (!drag) return;
    const { body, form, box, original, tasks, pointer } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    frame = undefined;
    if (!box) return;
    box.remove();
    if (body.hasPointerCapture(pointer)) body.releasePointerCapture(pointer);
    if (cancel && body.isConnected) update(form, tasks, original);
  }

  screen.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.pointerType !== "mouse" || event.target.closest("input, button, label, a, [data-drag-task]")) return;
    const body = event.target.closest("#transfer-rows tbody");
    if (!body) return;
    finish();
    const tasks = [...body.querySelectorAll('[name="task"]')];
    drag = {
      body, form: body.closest("form"), wrapper: body.closest(".table-scroll"), tasks,
      original: new Set(tasks.filter(task => task.checked)), toggle: event.ctrlKey || event.metaKey,
      pointer: event.pointerId, startX: event.clientX, startY: event.pageY,
      x: event.clientX, y: event.clientY
    };
  });

  window.addEventListener("pointermove", event => {
    if (event.pointerId !== drag?.pointer) return;
    if (!(event.buttons & 1) || !drag.body.isConnected) { finish(); return; }
    if (!drag.box) {
      if (Math.hypot(event.clientX - drag.startX, event.pageY - drag.startY) < 5) return;
      drag.body.setPointerCapture(drag.pointer);
      drag.box = document.createElement("div");
      drag.box.className = "transfer-marquee";
      drag.box.setAttribute("aria-hidden", "true");
      document.body.append(drag.box);
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (frame === undefined) frame = requestAnimationFrame(paint);
  });
  window.addEventListener("pointerup", event => {
    if (event.pointerId !== drag?.pointer) return;
    if (drag.box) {
      cancelAnimationFrame(frame);
      drag.x = event.clientX;
      drag.y = event.clientY;
      paint(false);
    }
    finish();
  });
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === drag?.pointer) finish(true);
  });
  window.addEventListener("blur", () => finish(true));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag?.box) {
      event.preventDefault();
      finish(true);
    }
  });
}

// Controla o posicionamento, tamanho e estado das janelas flutuantes.
function floatingWindow(dialog, anchor, parent) {
  const content = dialog.querySelector(".window-content");
  let normal;
  let mode = "normal";
  let pointer;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function bounds() {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    return {
      left, top,
      right: left + (viewport?.width ?? innerWidth),
      bottom: top + (viewport?.height ?? innerHeight)
    };
  }

  function limits(view) {
    return {
      width: view.right - view.left,
      height: view.bottom - view.top,
      minWidth: Math.min(300, view.right - view.left),
      minHeight: Math.min(170, view.bottom - view.top)
    };
  }

  function fit(rect, view) {
    const size = limits(view);
    const width = clamp(rect.width, size.minWidth, size.width);
    const height = clamp(rect.height, size.minHeight, size.height);
    return {
      left: clamp(rect.left, view.left, view.right - width),
      top: clamp(rect.top, view.top, view.bottom - height),
      width, height
    };
  }

  function paint() {
    if (!dialog.open || dialog.hidden || !normal) return;
    const view = bounds();
    const size = limits(view);
    let rect = fit(normal, view);
    if (mode === "maximized") {
      rect = { left: view.left, top: view.top, width: size.width, height: size.height };
    } else if (mode === "minimized") {
      rect.height = Math.min(54, size.height);
      rect.top = clamp(normal.top, view.top, view.bottom - rect.height);
    }
    Object.assign(dialog.style, {
      left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px"
    });
  }

  function setMode(next) {
    mode = next;
    dialog.dataset.windowState = mode;
    for (const button of dialog.querySelectorAll("[data-window-mode]")) {
      const active = button.dataset.windowMode === mode;
      const label = active ? "Restaurar janela"
        : button.dataset.windowMode === "minimized" ? "Minimizar janela" : "Maximizar janela";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.firstElementChild.textContent = active ? "❐" : button.dataset.windowMode === "minimized" ? "−" : "□";
    }
    paint();
  }

  function position() {
    if (!dialog.open || dialog.hidden) return;
    if (!normal) {
      const view = bounds();
      const width = dialog.offsetWidth;
      const height = dialog.offsetHeight;
      const opener = parent?.open && !parent.hidden ? parent : anchor;
      const origin = opener?.isConnected && opener.getBoundingClientRect();
      let left = view.left + (view.right - view.left - width) / 2;
      let top = view.top + (view.bottom - view.top - height) / 2;
      if (origin) {
        const right = origin.right + 8;
        const leftOf = origin.left - width - 8;
        left = right + width <= view.right ? right : leftOf >= view.left ? leftOf : origin.left + 28;
        top = origin.top + (opener === parent ? 28 : 0);
      }
      normal = { width, height, left, top };
    }
    paint();
  }

  function focus() {
    content.querySelector(".window-title h2")?.focus({ preventScroll: true });
  }

  function render(markup, submittedForm) {
    const scroll = content.scrollTop;
    const active = document.activeElement;
    const activeForm = active.form?.dataset.windowForm;
    const drafts = [...content.querySelectorAll("textarea, input[type=date]")]
      .filter(field => field.form !== submittedForm && field.value !== field.defaultValue)
      .map(field => ({ form: field.form?.dataset.windowForm, name: field.name, value: field.value }));
    const openDetails = [...content.querySelectorAll("details[open]")].map(details => details.className);
    content.innerHTML = markup;
    for (const element of content.querySelectorAll("[id]")) {
      if (element.tagName === "FORM") element.dataset.windowForm = element.id;
      element.id = dialog.id + "-" + element.id;
    }
    for (const attribute of ["for", "aria-describedby"]) {
      for (const element of content.querySelectorAll(`[${attribute}]`)) {
        element.setAttribute(attribute, dialog.id + "-" + element.getAttribute(attribute));
      }
    }
    for (const form of content.querySelectorAll("[data-window-form]")) {
      for (const draft of drafts) {
        if (draft.form === form.dataset.windowForm && form.elements[draft.name]) form.elements[draft.name].value = draft.value;
      }
      if (activeForm === form.dataset.windowForm && !active.isConnected && active.name) {
        form.elements[active.name]?.focus({ preventScroll: true });
      }
    }
    for (const details of content.querySelectorAll("details")) details.open = openDetails.includes(details.className);
    dialog.setAttribute("aria-labelledby", dialog.id + "-dialog-title");
    dialog.classList.toggle("event-dialog", Boolean(anchor || parent));
    dialog.open = true;
    position();
    setMode(mode);
    content.scrollTop = scroll;
  }

  function end(event) {
    if (!pointer || (event.pointerId !== undefined && event.pointerId !== pointer.id)) return;
    const id = pointer.id;
    pointer = null;
    document.documentElement.classList.remove("moving-window");
    if (dialog.hasPointerCapture(id)) dialog.releasePointerCapture(id);
  }

  dialog.addEventListener("pointerdown", event => {
    if (pointer || event.button !== 0 || !event.isPrimary || mode === "maximized") return;
    const edge = event.target.closest("[data-edge]")?.dataset.edge;
    const header = event.target.closest(".dialog-heading");
    if (!edge && (!header || event.target.closest("button, a, input, select, textarea"))) return;
    if (edge && mode !== "normal") return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, edge,
      rect: dialog.getBoundingClientRect().toJSON() };
    dialog.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("moving-window");
    event.preventDefault();
  });

  dialog.addEventListener("pointermove", event => {
    if (!pointer || pointer.id !== event.pointerId) return;
    const { rect, edge } = pointer;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (dx === 0 && dy === 0) return;
    const view = bounds();
    if (!edge) {
      const width = Math.min(rect.width, view.right - view.left);
      const height = Math.min(rect.height, view.bottom - view.top);
      normal = {
        ...normal,
        left: clamp(rect.left + dx, view.left, view.right - width),
        top: clamp(rect.top + dy, view.top, view.bottom - height)
      };
    } else {
      const size = limits(view);
      const left = edge.includes("w") ? clamp(rect.left + dx, view.left, rect.right - size.minWidth) : rect.left;
      const right = edge.includes("e") ? clamp(rect.right + dx, rect.left + size.minWidth, view.right) : rect.right;
      const top = edge.includes("n") ? clamp(rect.top + dy, view.top, rect.bottom - size.minHeight) : rect.top;
      const bottom = edge.includes("s") ? clamp(rect.bottom + dy, rect.top + size.minHeight, view.bottom) : rect.bottom;
      normal = fit({ left, top, width: right - left, height: bottom - top }, view);
    }
    paint();
  });

  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "close"]) {
    dialog.addEventListener(type, end);
  }
  dialog.addEventListener("click", event => {
    const button = event.target.closest("[data-window-mode]");
    if (button) setMode(mode === button.dataset.windowMode ? "normal" : button.dataset.windowMode);
  });
  dialog.addEventListener("cancel", event => event.preventDefault());
  function viewportChanged() {
    end({});
    paint();
  }
  window.addEventListener("resize", viewportChanged);
  window.visualViewport?.addEventListener("resize", viewportChanged);
  return {
    render, focus, reposition: position,
    activate() {
      if (mode === "minimized") setMode("normal");
      focus();
    },
    destroy() {
      end({});
      window.removeEventListener("resize", viewportChanged);
      window.visualViewport?.removeEventListener("resize", viewportChanged);
    }
  };
}

