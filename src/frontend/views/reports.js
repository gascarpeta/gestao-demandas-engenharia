// Relatórios e indicadores de demandas.
Object.assign(View, (() => {
  const { esc, date, badge } = View;

  // Exibe os filtros de serviços e períodos usados nos relatórios do coordenador.
  function kpi(filters) {
    return `<section class="panel kpi-panel"><div class="panel-heading"><div><h2>Indicadores de demandas</h2><p>Selecione o serviço, a empresa e o período das conclusões.</p></div></div>
      <form id="kpi-form" class="kpi-filters">
      <label>Serviço<select name="service" id="kpi-service"><option value="">Todos os serviços</option>${filters.service ? `<option selected value="${esc(filters.service)}">${esc(filters.service)}</option>` : ""}</select></label>
      <label>Empresa ou CNPJ<input name="company" value="${esc(filters.company)}" placeholder="Todas as empresas"></label>
      <label>Data inicial<input type="date" name="from" value="${esc(filters.from)}" required></label>
      <label>Data final<input type="date" name="to" value="${esc(filters.to)}" required></label>
      <label>Extrato<select name="mode">${[["completed","Concluídas no período"],["pending","Pendências atuais"],["all","Todas (concluídas e pendentes)"]].map(([value,label]) => `<option value="${value}" ${filters.mode === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <div class="kpi-filter-actions row"><button class="primary" type="submit">Aplicar filtros</button><button type="button" data-action="kpi-reset">Limpar filtros</button></div></form>
      <p class="kpi-help muted">As datas filtram as conclusões. As pendências atuais incluem todas as pendências em aberto, independentemente do período.</p>
      <div id="kpi-results" aria-live="polite"></div></section>`;
  }
  // Mostra os indicadores e as demandas que compõem o relatório.
  function kpiResults(report, url) {
    const metrics = [["Concluídas no período", report.totals.completed, "green"], ["Pendências atuais", report.totals.pending, "blue"], ["Atrasadas", report.totals.late, "red"]];
    const rows = report.rows.map(d => `<tr><td><button type="button" class="record-name" data-id="${d.id}">${esc(d.serv)}</button><small class="muted">#${d.id} · ${esc(d.razao)} · ${esc(d.cnpj)}</small></td><td>${esc(d.resp || "Sem responsável")}</td><td>${badge(d.status, { "Concluída": "green", "Em andamento": "blue", "Atrasada": "red" }[d.status] || "neutral")}</td><td>${date(d.ag)}</td><td>${date(d.completionDate)}</td></tr>`).join("");
    const pages = Math.max(1, Math.ceil(report.total / 50));
    return `<div class="kpi-metrics">${metrics.map(([label,value,color]) => `<div class="kpi-metric"><span>${label}</span><strong class="${color}">${value.toLocaleString("pt-BR")}</strong></div>`).join("")}</div>
      <div class="kpi-heading"><div><h2>Indicadores por serviço</h2><p class="muted">${date(report.from)} a ${date(report.to)}</p></div></div>
      <div class="table-scroll kpi-by-service"><table><thead><tr><th>Serviço</th><th>Concluídas no período</th><th>Pendências atuais</th><th>Atrasadas</th></tr></thead><tbody>${report.byService.map(group => `<tr><td><button type="button" class="text-button" data-action="kpi-service" data-service="${esc(group.service)}">${esc(group.service)}</button></td><td>${group.completed}</td><td>${group.pending}</td><td>${group.late}</td></tr>`).join("") || '<tr><td colspan="4">Não há registros para estes filtros.</td></tr>'}</tbody></table></div>
      <div class="kpi-heading kpi-extract"><div><h2>Extrato de demandas</h2><p class="muted">${report.total.toLocaleString("pt-BR")} ${report.total === 1 ? "demanda" : "demandas"} no resultado</p></div>
        <div class="row"><a class="kpi-export" href="${esc(url + "&format=csv")}">Baixar CSV</a><a class="kpi-export" href="${esc(url + "&format=print")}" target="_blank" rel="noopener">Imprimir / PDF</a></div></div>
      <div class="table-scroll kpi-records"><table><thead><tr><th>Demanda / Empresa</th><th>Responsável atual</th><th>Status atual</th><th>Prazo</th><th>Concluída em</th></tr></thead><tbody>${rows || '<tr><td colspan="5">Nenhuma demanda neste recorte.</td></tr>'}</tbody></table></div>
      ${pages > 1 ? `<div class="result-count row"><button data-action="kpi-page" data-step="-1" ${report.page === 0 ? "disabled" : ""}>Anterior</button><span>${report.page + 1} / ${pages}</span><button data-action="kpi-page" data-step="1" ${report.page === pages - 1 ? "disabled" : ""}>Próxima</button></div>` : ""}`;
  }

  return { kpi, kpiResults };
})());
