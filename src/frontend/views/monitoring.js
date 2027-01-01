// Indicadores de saúde e manutenção.
Object.assign(View, (() => {
  const { esc, badge, empty } = View;

  const eventKinds = { operation: "Movimentação", validation: "Validação rejeitada", conflict: "Conflito de edição", denied: "Acesso negado", technical: "Falha técnica", slow: "Resposta lenta" };
  const operationNames = { "work:note": "Salvar anotação", "work:finish": "Concluir demanda", "work:reopen": "Reabrir demanda", "work:follow-up": "Reagendar demanda",
    saveDemand: "Salvar demanda", prospect: "Prospecção", reschedule: "Reagendar manualmente", remove: "Arquivar demanda", addEmployee: "Cadastrar funcionário",
    redistribute: "Redistribuir", applyDistribution: "Confirmar distribuição", undoDistribution: "Desfazer distribuição", importSheet: "Importar planilha", distributionPlan: "Prévia de distribuição", maintenance: "Manutenção do banco", action: "Operação" };
  // Monta o painel do coordenador com os controles de acompanhamento e manutenção.
  function monitoring(filters) {
    const select = (id, label, values, selected) => `<label>${label}<select id="${id}" data-monitor-filter>${values.map(([value, text]) => `<option value="${esc(value)}"${selected === value ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
    const actors = [["", "Todos os funcionários"], ...Object.keys(Model.users).sort((a, b) => a.localeCompare(b, "pt-BR")).map(name => [name, name])];
    return `<section class="panel pilot-panel"><div class="panel-heading"><div><h2>Saúde da operação</h2><p>Indicadores da API e do banco de dados.</p></div><div class="row"><button type="button" data-action="monitor-refresh">Atualizar</button><button type="button" class="primary" data-action="monitor-maintenance" title="Verifica a conexão e atualiza as estatísticas desatualizadas do banco">Manutenção leve</button></div></div><div id="monitor-health" aria-live="polite">Carregando…</div><div id="maintenance-result" class="maintenance-result" role="status" hidden></div></section>
      <section class="panel"><div class="panel-heading"><div><h2>Histórico de ocorrências e movimentações</h2><p>Use os filtros para identificar situações que precisam de acompanhamento.</p></div></div>
      <div class="monitor-filters">${select("monitor-hours", "Período", [["0.25", "Últimos 15 minutos"], ["24", "Últimas 24 horas"], ["168", "Últimos 7 dias"]], filters.hours)}${select("monitor-actor", "Funcionário", actors, filters.actor)}${select("monitor-kind", "Tipo", [["", "Todos os tipos"], ...Object.entries(eventKinds)], filters.kind)}</div><div id="monitor-events" aria-live="polite">Carregando…</div></section>`;
  }
  // Apresenta a situação do banco, latência, falhas e ocorrências lentas.
  function monitoringHealth(data) {
    const { health, metrics } = data;
    const metric = (label, value, color = "") => `<div class="kpi-metric"><span>${label}</span><strong class="${color}">${esc(value)}</strong></div>`;
    const fmt = value => value == null ? "—" : Number(value).toLocaleString("pt-BR");
    const status = health.database === "online" ? "Operacional" : "Indisponível";
    return `<div class="monitor-status">${badge(status, health.database === "online" ? "green" : "red")}<small>Banco de dados · atualizado ${new Date().toLocaleTimeString("pt-BR")}</small></div>
      <div class="kpi-metrics monitor-metrics">${metric("Requisições", fmt(metrics.requests))}${metric("Tempo p95 (faixa)", metrics.p95 == null ? "—" : fmt(metrics.p95) + " ms", metrics.p95 >= 500 ? "red" : "green")}${metric("Respostas lentas (≥ " + data.slowLimit + " ms)", fmt(metrics.slow), metrics.slow ? "red" : "green")}${metric("Falhas técnicas", fmt(metrics.technicalErrors), metrics.technicalErrors ? "red" : "green")}${metric("Operações recusadas / 4xx", fmt(metrics.rejected), metrics.rejected ? "gold" : "")}${metric("Maior tempo de resposta", metrics.maxMs == null ? "—" : fmt(metrics.maxMs) + " ms")}</div>
      <details class="monitor-details"><summary>Detalhes técnicos</summary><p>Processo ativo há ${fmt(Math.floor(health.uptimeSeconds / 60))} min · memória ${fmt(health.rssMb)} MB · atraso do loop de eventos p95 ${fmt(health.eventLoopP95)} ms · registros descartados por limite ${fmt(health.dropped)}</p><p class="muted">Indicadores de requisições são coletados em intervalos e o p95 usa faixas de latência. Conflitos de edição e validações são ocorrências operacionais, separadas das falhas técnicas.</p></details>`;
  }
  // Lista ocorrências e movimentações com datas, funcionários e demandas relacionadas.
  function monitoringEvents(data) {
    if (data.health.database !== "online") return '<div class="empty"><p>O banco está indisponível. O histórico será consultado assim que a conexão retornar.</p></div>';
    const pages = Math.max(1, Math.ceil(data.total / 50));
    const colors = { operation: "green", validation: "gold", conflict: "gold", denied: "red", technical: "red", slow: "red" };
    const rows = data.events.map(event => `<tr><td>${esc(new Date(event.occurred_at).toLocaleString("pt-BR"))}</td><td>${esc(event.actor || "—")}</td><td>${badge(eventKinds[event.kind] || event.kind, colors[event.kind] || "neutral")}</td><td>${esc(operationNames[event.operation] || event.operation)}${event.demand_id ? `<br><button class="text-button" data-id="${esc(event.demand_id)}">#${esc(event.demand_id)}</button>` : ""}</td><td>${esc(event.reason || "—")}</td><td>${event.duration_ms == null ? "—" : fmtMs(event.duration_ms)}</td></tr>`).join("");
    const body = rows ? `<div class="table-scroll"><table><thead><tr><th>Data e hora</th><th>Funcionário</th><th>Tipo</th><th>Operação</th><th>Ocorrência</th><th>Tempo</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty("Nenhuma ocorrência neste filtro.");
    return body + `<div class="result-count row"><span>${data.total} registros</span>${pages > 1 ? `<button type="button" data-action="monitor-page" data-step="-1" ${data.page === 0 ? "disabled" : ""}>Anterior</button><span>${data.page + 1} / ${pages}</span><button type="button" data-action="monitor-page" data-step="1" ${data.page >= pages - 1 ? "disabled" : ""}>Próxima</button>` : ""}</div>`;
  }
  // Apresenta o resultado da manutenção leve do banco.
  function maintenanceResult(data) {
    const labels = { demands: "Demandas", companies: "Empresas", employees: "Funcionários", app_state: "Estado da aplicação", operation_events: "Histórico de ocorrências", monitor_minutes: "Indicadores de desempenho" };
    const states = { updated: ["Estatísticas atualizadas", "green"], current: ["Estatísticas em dia", "neutral"], deferred: ["Adiada", "gold"] };
    const message = data.updated ? `${data.updated} ${data.updated === 1 ? "tabela atualizada" : "tabelas atualizadas"}.` : "Nenhuma tabela precisou de atualização.";
    return `<div class="monitor-status">${badge(data.deferred ? "Concluída com ressalvas" : "Manutenção concluída", data.deferred ? "gold" : "green")}
      <small>${esc(message)} ${data.deferred ? `${esc(data.deferred)} adiada(s) por concorrência, permissão ou limite de execução.` : ""}</small></div>
      <p class="muted">Teste da conexão ao banco: ${fmtMs(data.beforeMs)} → ${fmtMs(data.afterMs)} · manutenção em ${fmtMs(data.durationMs)}.</p>
      <details><summary>Ver tabelas verificadas</summary><ul>${data.checked.map(row => `<li>${esc(labels[row.table] || row.table)} ${badge(...(states[row.status] || states.deferred))}</li>`).join("")}</ul></details>
      ${data.autovacuum ? "" : '<p class="form-error">A manutenção automática do PostgreSQL está desativada. Comunique a TI.</p>'}
      <p class="muted">A atualização de estatísticas pode melhorar o plano das consultas. A latência observada pelos funcionários depende também da rede e da carga do servidor.</p>`;
  }
  const fmtMs = value => Number(value).toLocaleString("pt-BR") + " ms";

  return { monitoring, monitoringHealth, monitoringEvents, maintenanceResult };
})());
