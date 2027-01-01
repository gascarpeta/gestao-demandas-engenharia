// Pendências por empresa, portal e filtros.
Object.assign(View, (() => {
  const { icon, esc, date, status, badge, empty, options } = View;

  // Monta as linhas da tabela com demanda, empresa, responsável, prioridade, prazo e status.
  function demandRows(items) {
    const today = Model.day();
    return items.map(d => `
      <tr><td><button class="record-name" data-id="${d.id}">${esc(d.serv)}</button><small>#${d.id} · ${esc(d.razao)}</small><small class="mobile-meta">${esc(d.resp)} · Prioridade ${esc(d.pri.toLocaleLowerCase("pt-BR"))}</small></td>
      <td>${esc(d.resp)}</td><td>${badge(d.pri, { Alta: "red", Média: "gold", Baixa: "neutral" }[d.pri])}</td>
      <td>${date(d.ag)}</td><td>${status(d, today)}</td><td><button class="icon-button" aria-label="Ver demanda ${d.id}" data-id="${d.id}">${icon("arrow")}</button></td></tr>`).join("");
  }
  function demandTable(body) {
    return `<div class="table-scroll"><table><thead><tr><th>Demanda</th><th>Responsável</th><th>Prioridade</th><th>Prazo</th><th>Status</th><th><span class="sr-only">Detalhes</span></th></tr></thead>${body}</table></div>`;
  }
  function table(items, filtered = false) {
    if (!items.length) return empty(filtered ? "Nenhuma demanda corresponde aos filtros." : "Nenhuma demanda encontrada.");
    return demandTable("<tbody>" + demandRows(items) + "</tbody>");
  }
  // Organiza as pendências por empresa e exibe os grupos expansíveis.
  function tracking(groups, filtered = false, expandedCompanies) {
    const active = groups.filter(group => group.demands.length);
    if (!active.length) {
      return empty(filtered ? "Nenhuma pendência corresponde aos filtros." : "Você não tem pendências para as empresas da sua agenda de hoje.");
    }
    return demandTable(active.map(({ client, demands }, index) => {
      const id = "company-rows-" + index;
      const expanded = expandedCompanies?.has(client.cnpj) ?? false;
      return `<tbody><tr class="tracking-group"><th colspan="6">
        <button id="${id}-toggle" class="company-toggle" data-action="toggle-company" data-company="${esc(client.cnpj)}" aria-controls="${id}" aria-expanded="${expanded}">
          ${icon("chevron")}<strong>${esc(client.razao)}</strong><small>${demands.length} ${demands.length === 1 ? "pendência" : "pendências"}</small>
        </button></th></tr></tbody>
        <tbody id="${id}" class="company-demands" aria-labelledby="${id}-toggle" ${expanded ? "" : "hidden"}>${expanded ? demandRows(demands) : ""}</tbody>`;
    }).join(""));
  }
  const attentionNames = { today: "Vencem hoje", upcoming: "Vencem nos próximos 7 dias", high: "Em aberto com prioridade alta", unassigned: "Em aberto sem responsável" };

  // Monta os filtros da aba Demandas e do Portal de demandas.
  function register(filters, user, portal = false) {
    const statuses = !portal && Model.levels.includes(Model.users[user]) ? Model.statuses.slice(0, 1) : Model.statuses;
    return `<section class="panel"><div class="filters">
      <label class="search">${icon("search")}<input id="search" type="search" placeholder="Buscar por serviço, empresa, CNPJ ou ID" aria-label="Buscar demandas" value="${esc(filters.query)}"></label>
      <select id="status-filter" aria-label="Filtrar por status">${options(["Todos os status", ...statuses, "Atrasada"], filters.status)}</select>
      <select id="priority-filter" aria-label="Filtrar por prioridade">${options(["Todas as prioridades", ...Model.priorities], filters.priority)}</select>
      ${!portal && attentionNames[filters.attention] ? `<span class="agenda-filter-note" id="attention-filter-note">${attentionNames[filters.attention]}</span>` : ""}
      <button class="text-button" id="clear-filters" data-action="clear-filters" hidden>${icon("close")} Limpar filtros</button>
      </div><div id="results"></div></section>`;
  }

  return { table, tracking, demandRows, register };
})());
