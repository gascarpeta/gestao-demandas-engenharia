// Equipe, distribuição e importação de planilhas.
Object.assign(View, (() => {
  const { esc, date, empty, options } = View;

  // Monta a área de gerenciamento de equipe, distribuição e planilha.
  function staff() {
    return `<section class="panel pilot-panel distribution-workspace"><div class="panel-heading"><div><h2>Distribuição de demandas</h2><p>Distribua as pendências de cada nível de acordo com a capacidade da equipe.</p></div></div>
      <form id="transfer-form" class="pilot-form transfer-form">
        <div class="distribution-toolbar">
          <div class="row distribution-levels" role="group" aria-label="Nível da distribuição">${Model.levels.map(level => `<button type="button" data-action="distribution-level" data-level-choice="${level}" aria-pressed="false">${level}</button>`).join("")}</div>
          <div class="distribution-top-actions"><button class="primary" type="button" data-action="distribution-auto">Distribuir automaticamente</button>
            <button type="button" data-action="distribution-history" aria-expanded="false">Histórico de transferências</button></div>
        </div>
        <div class="distribution-overview" id="distribution-overview" aria-live="polite"></div>
        <p class="muted distribution-rule">Efetivos: 17 tarefas por dia. Estagiários: 8 tarefas por dia. A distribuição considera a carga já atribuída e a capacidade proporcional de cada colaborador.</p>
        <p class="form-error" role="alert"></p>
        <div class="distribution-layout">
          <section class="distribution-demands" aria-labelledby="distribution-demands-title">
            <h3 id="distribution-demands-title">Demandas em aberto</h3>
            <div class="distribution-filters">
              <label>Busca<input name="q" type="search" maxlength="200" placeholder="Demanda, fornecedor ou #ID"></label>
              <label>Responsável atual<select name="owner"></select></label>
              <label>Serviço<select name="service"><option value="">Todos os serviços</option></select></label>
              <label>Prioridade<select name="priority"><option value="">Todas</option>${options(Model.priorities)}</select></label>
              <label>Ordenar por<select name="sort"><option value="date">Prazo</option><option value="priority">Prioridade</option><option value="supplier">Fornecedor</option></select></label>
            </div>
            <div class="transfer-selection-bar"><span id="transfer-count" role="status" aria-atomic="true"></span><div class="row">
              <button type="button" class="text-button" data-action="distribution-all">Selecionar resultados</button>
              <button type="button" class="text-button" data-action="distribution-clear">Limpar seleção</button>
            </div></div>
            <p class="distribution-auto-scope muted" id="distribution-auto-scope"></p>
            <small id="transfer-range-help" class="muted">Arraste sobre as linhas para selecionar. Use a alça ⋮⋮ para levar a seleção até um colaborador.</small>
            <div id="transfer-rows"></div>
          </section>
          <section class="distribution-team" aria-labelledby="distribution-team-title">
            <h3 id="distribution-team-title">Equipe do nível</h3>
            <div id="distribution-people"></div>
            <div class="distribution-actions">
              <button type="button" class="primary" data-action="distribution-preview">Revisar distribuição</button>
              <button type="button" class="text-button" data-action="distribution-reset">Limpar plano</button>
              <button type="button" class="text-button" data-action="distribution-undo" hidden>Desfazer última distribuição</button>
            </div>
          </section>
        </div>
        <section id="distribution-review" hidden></section>
        <section id="distribution-history" hidden></section>
      </form></section>
      <section class="panel pilot-panel"><div class="panel-heading"><h2>Perfis de teste</h2></div>
      <form id="employee-form" class="pilot-form">
        <label>Nome<input name="name" maxlength="90" required></label>
        <label>Nível<select name="level" aria-label="Nível">${options(Model.levels)}</select></label>
        <label>Vínculo<select name="category" aria-label="Vínculo">${options(["Efetivo", "Estagiário"])}</select></label>
        <label>Turno<select name="shift" aria-label="Turno">${options(["Integral", "Manhã", "Tarde"])}</select></label>
        <button class="primary">Cadastrar perfil</button><p class="form-error" role="alert"></p>
      </form>
      <div class="table-scroll"><table><thead><tr><th>Nome</th><th>Nível</th><th>Vínculo</th><th>Turno</th><th>Tarefas por dia</th></tr></thead>
        <tbody>${Object.entries(Model.staff()).map(([name, data]) => `<tr><td>${esc(name)}</td><td>${esc(data.level)}</td><td>${esc(data.category)}</td><td>${esc(data.shift)}</td><td>${data.level === "C" ? "—" : Model.capacity(name)}</td></tr>`).join("")}</tbody></table></div>
      </section>
      <section class="panel pilot-panel"><div class="panel-heading"><div><h2>Planilha de demandas</h2><p>Exporte os dados atuais ou importe o CSV editado no Google Planilhas.</p></div></div>
      <form id="sheet-form" class="pilot-form"><a href="/api/sheet.csv" download>Baixar planilha atual (CSV)</a><label>Planilha editada<input type="file" name="sheet" accept=".csv,text/csv" required></label><button class="primary">Importar alterações</button><p class="form-error" role="alert"></p></form></section>`;
  }

  function transferRows({ rows, page, total }, staged) {
    if (!total) return empty("Nenhuma demanda em aberto com os filtros atuais.");
    const pages = Math.ceil(total / 50);
    return `<div class="table-scroll"><table><thead><tr><th scope="col"><label class="transfer-check"><input type="checkbox" name="selectPage"><span class="sr-only">Selecionar página</span></label></th><th>Demanda</th><th>Prioridade</th><th>Prazo</th><th>Responsável</th></tr></thead><tbody>
      ${rows.map(d => `<tr><td><input type="checkbox" name="task" value="${d.id}" aria-label="Selecionar demanda ${d.id}" aria-describedby="transfer-range-help"><span draggable="true" class="distribution-grip" data-drag-task="${d.id}" title="Arrastar demanda ${d.id}" aria-hidden="true">⋮⋮</span></td><td><strong>${esc(d.serv)}</strong><small class="muted">#${d.id} · ${esc(d.razao)}</small></td><td>${esc(d.pri)}</td><td>${date(d.ag)}</td><td>${esc(d.resp || "Sem responsável")}${staged.has(d.id) ? `<small class="distribution-planned">→ ${esc(staged.get(d.id))} <button type="button" class="text-button" data-action="distribution-remove" data-task="${d.id}" aria-label="Retirar demanda ${d.id} do plano">×</button></small>` : ""}</td></tr>`).join("")}
      </tbody></table></div>${pages > 1 ? `<div class="result-count row"><button type="button" data-action="transfer-page" data-step="-1" ${page === 0 ? "disabled" : ""}>Anterior</button><span>${page + 1} / ${pages}</span><button type="button" data-action="transfer-page" data-step="1" ${page + 1 === pages ? "disabled" : ""}>Próxima</button></div>` : ""}`;
  }
  function distributionPeople(team, staged) {
    const counts = new Map();
    for (const name of staged.values()) counts.set(name, (counts.get(name) || 0) + 1);
    return team.map(employee => `<article class="distribution-person" data-assignee="${esc(employee.name)}">
      <div><strong>${esc(employee.name)}</strong><small>${esc(employee.category)} · ${esc(employee.shift)}</small></div>
      <div class="distribution-person-load"><span><strong>${employee.open.toLocaleString("pt-BR")}</strong> em aberto</span><span>${employee.due} hoje / ${employee.capacity} por dia</span></div>
      <meter min="0" max="${employee.capacity}" value="${Math.min(employee.due, employee.capacity)}" aria-label="Carga diária de ${esc(employee.name)}"></meter>
      <div class="row"><button type="button" data-action="distribution-assign" data-assignee="${esc(employee.name)}">Atribuir seleção</button>${counts.has(employee.name) ? `<small class="distribution-planned">${counts.get(employee.name)} no plano</small>` : ""}</div></article>`).join("") || empty("Nenhum colaborador neste nível.");
  }
  // Exibe as atribuições previstas e a carga de cada funcionário antes de confirmar.
  function distributionReview(plan, automatic) {
    const groups = new Map();
    for (const move of plan.moves) {
      if (!groups.has(move.to)) groups.set(move.to, []);
      groups.get(move.to).push(move);
    }
    return `<h3 tabindex="-1">${automatic ? "Prévia da distribuição automática" : "Prévia da distribuição"}</h3>
      <p class="muted">${plan.selected} demandas consideradas · ${plan.moves.length} ${plan.moves.length === 1 ? "alteração" : "alterações"} no plano.</p>
      <div class="table-scroll distribution-preview-loads"><table><thead><tr><th>Colaborador</th><th>Capacidade diária</th><th>Em aberto antes</th><th>Em aberto depois</th><th>Atividades de hoje após</th></tr></thead><tbody>
      ${plan.loads.map(load => `<tr><td>${esc(load.name)}<small>${esc(load.category)}</small></td><td>${load.capacity}</td><td>${load.before}</td><td><strong>${load.after}</strong></td><td>${load.afterDue}</td></tr>`).join("")}</tbody></table></div>
      ${plan.moves.length ? `
      ${plan.loads.filter(load => load.before !== load.after || groups.has(load.name)).map(load => `<details class="distribution-review-group"><summary>${esc(load.name)} · Recebe ${groups.get(load.name)?.length || 0} · ${load.before} → ${load.after} em aberto</summary>
      <ul>${(groups.get(load.name) || []).map(move => `<li>#${move.id} · ${esc(move.serv)} · ${esc(move.razao)} <small class="muted">${esc(move.from || "Sem responsável")}</small></li>`).join("") || "<li>Nenhuma nova demanda para este colaborador.</li>"}</ul></details>`).join("")}
      <div class="row"><button type="button" class="primary" data-action="distribution-confirm">Confirmar distribuição</button><button type="button" data-action="distribution-cancel">Cancelar</button></div>`
      : '<p class="muted">A carga desta seleção já está equilibrada. Nenhuma alteração necessária.</p><button type="button" data-action="distribution-cancel">Fechar prévia</button>'}`;
  }
  function distributionHistory(data) {
    const pages = Math.max(1, Math.ceil(data.total / 25));
    return `<h3 tabindex="-1">Histórico de transferências</h3><p class="muted">${data.total} registros do nível selecionado</p>
      <div class="table-scroll"><table><thead><tr><th>Data e hora</th><th>Demanda</th><th>Realizada por</th><th>Transferência</th></tr></thead><tbody>
      ${data.rows.map(row => `<tr><td>${row.at ? esc(new Date(row.at).toLocaleString("pt-BR", {timeZone:"America/Sao_Paulo"})) : "—"}</td><td><button type="button" class="record-name" data-id="${row.id}">${esc(row.service)}</button><small>#${row.id} · ${esc(row.company)}</small></td><td>${esc(row.author)}</td><td class="distribution-history-note">${esc(row.text)}</td></tr>`).join("") || '<tr><td colspan="4">Nenhuma transferência registrada.</td></tr>'}</tbody></table></div>
      ${pages > 1 ? `<div class="result-count row"><button type="button" data-action="distribution-history-page" data-step="-1" ${data.page === 0 ? "disabled" : ""}>Anterior</button><span>${data.page + 1} / ${pages}</span><button type="button" data-action="distribution-history-page" data-step="1" ${data.page === pages - 1 ? "disabled" : ""}>Próxima</button></div>` : ""}`;
  }

  return { staff, transferRows, distributionPeople, distributionReview, distributionHistory };
})());
