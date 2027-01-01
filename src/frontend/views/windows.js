// Janelas e formulários de demandas e empresas.
Object.assign(View, (() => {
  const { icon, esc, date, options, badge, status } = View;

  const close = `<button class="icon-button" data-action="close" aria-label="Fechar">${icon("close")}</button>`;
  // Monta o cabeçalho e os controles de cada janela.
  function dialogHead(title, detail) {
    return `<div class="dialog-heading">
      <div class="window-title"><h2 id="dialog-title" tabindex="-1">${esc(title)}</h2>${detail ? `<p>${esc(detail)}</p>` : ""}</div>
      <div class="window-controls">
        <button type="button" class="icon-button" data-window-mode="minimized" aria-label="Minimizar janela" title="Minimizar janela"><span aria-hidden="true">−</span></button>
        <button type="button" class="icon-button" data-window-mode="maximized" aria-label="Maximizar janela" title="Maximizar janela"><span aria-hidden="true">□</span></button>
        ${close}
      </div></div>`;
  }
  // Monta o formulário para cadastrar ou editar uma demanda.
  function edit(d, client, user) {
    const source = d || client || {};
    const rule = Model.serviceRule(d?.serv);
    const level = rule?.nivel || d?.nivel || Model.levels[0];
    const priority = rule?.pri || d?.pri || "Média";
    return dialogHead(d ? "Editar demanda" : "Nova demanda", d ? "#" + d.id + " · " + d.razao : "Informe os dados para encaminhar a demanda à engenharia.") +
      `<form id="demand-form" class="dialog-body" data-id="${d?.id || ""}" data-revision="${d?.revision || 0}" data-origin="${esc(client?.cnpj)}"><div class="form-grid">
      <label>Razão social<input required name="razao" maxlength="160" value="${esc(source.razao)}"></label>
      <label>CNPJ<input required name="cnpj" autocapitalize="characters" maxlength="18" placeholder="00.000.000/0000-00" value="${esc(source.cnpj)}"></label>
      <label class="full">Serviço<select required name="service" aria-label="Serviço" aria-describedby="service-rule">
        <option value="" disabled ${d ? "" : "selected"}>Selecione um serviço</option>
        ${options(Model.services, rule?.name)}
        <option value="other" ${d && !rule ? "selected" : ""}>Outro serviço</option>
      </select></label>
      <label class="full" id="custom-service" ${d && !rule ? "" : "hidden"}>Nome do serviço<input name="serv" maxlength="160" value="${esc(rule ? "" : d?.serv)}" ${d && !rule ? "required" : "disabled"}></label>
      <label>Nível<select name="nivel" aria-label="Nível" ${rule ? "disabled" : ""}>${options(Model.levels, level)}</select></label>
      <label>Prioridade<select name="pri" aria-label="Prioridade" ${rule ? "disabled" : ""}>${options(Model.priorities, priority)}</select></label>
      <small id="service-rule" class="full" ${rule ? "" : "hidden"}>Nível e prioridade definidos pelo serviço.</small>
      <label>Prazo<input type="date" required name="ag" value="${esc(d?.ag || Model.day())}"></label>
      ${d && Model.users[user] === "C" ? `<label>Responsável<select name="resp" aria-label="Responsável">${options(Model.people(level), d.resp)}</select></label>` : ""}
      <label class="full">Link do sistema interno<input required name="link" type="url" placeholder="https://" value="${esc(d?.link)}"></label>
      <label class="full">${d ? "Nova anotação (obrigatória ao mudar o prazo)" : "Anotação inicial"}<textarea ${d ? "" : "required"} name="nota" rows="3" maxlength="3000"></textarea></label>
      </div><p class="form-error" role="alert"></p><div class="dialog-actions"><button class="primary" type="submit">${d ? "Salvar alterações" : "Criar demanda"}</button></div></form>`;
  }
  const logTimestamp = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo"
  });
  // Exibe o histórico de anotações e movimentações em ordem.
  function history(items, openingAuthor) {
    if (!items.length) return '<p class="muted">Sem registros.</p>';
    return '<ol class="note-timeline">' + items.map((note, index) => {
      const opened = note.kind === "opened" || (index === 0 && openingAuthor);
      const match = typeof note === "string" && /^(.+?) · (\d{2}\/\d{2}\/\d{4}) · ([\s\S]*)$/.exec(note);
      const analysis = typeof note === "string" && /^(\d{2}\/\d{2}\/\d{4})(?: · |: )([\s\S]*)$/.exec(note);
      const author = note.author || match?.[1] || (opened ? openingAuthor : "Registro");
      const timestamp = typeof note.at === "string" ? new Date(note.at) : null;
      const hasTimestamp = timestamp && Number.isFinite(timestamp.getTime());
      const stamp = hasTimestamp ? logTimestamp.format(timestamp)
        : note.date || match?.[2] || analysis?.[1] || (opened ? "Data e horário não registrados" : "");
      const time = hasTimestamp ? `<time datetime="${esc(note.at)}">${esc(stamp)}</time>` : esc(stamp);
      return `<li><div class="note-meta"><strong>${esc(author)}</strong>${stamp ? `<small>${time}</small>` : ""}</div>
      ${opened ? '<small>Abertura da demanda</small>' : ""}${note.occurrence ? `<small>Visita de ${date(note.occurrence)}</small>` : ""}<p>${esc(note.text ?? match?.[3] ?? analysis?.[2] ?? note)}</p></li>`;
    }).reverse().join("") + '</ol>';
  }
  // Exibe os controles e o histórico de reagendamento.
  function scheduleControls(item, user, isClient) {
    const current = isClient ? item.prox : item.ag;
    const moves = item.reschedules || [];
    const canMove = Model.users[user] === "C" && (isClient || item.st === Model.statuses[0]);
    return `${canMove ? `<details class="schedule-editor"><summary>Reagendar manualmente</summary>
      <form id="schedule-form" ${isClient ? 'data-client="' + esc(item.cnpj) + '"' : 'data-id="' + item.id + '"'} data-date="${esc(current)}" data-revision="${item.revision || 0}">
        <label>Nova data<input name="date" type="date" min="${Model.day()}" required value="${current >= Model.day() ? esc(current) : Model.businessDay(0)}"></label>
        <label>Motivo do reagendamento<textarea name="note" rows="2" maxlength="3000" required></textarea></label>
        <button class="primary">Salvar nova data</button><p class="form-error" role="alert"></p>
      </form></details>` : ""}${moves.length ? `<details class="schedule-history"><summary>Histórico de reagendamentos (${moves.length})</summary>
      ${history(moves.map(move => ({ author: move.by, at: move.at, date: date(move.on), text: date(move.from) + " → " + date(move.to) + (move.note ? "\n" + move.note : "") })))}</details>` : ""}`;
  }
  // Monta a janela de detalhes da demanda com as ações permitidas ao perfil.
  function details(d, user, historyDate, agendaDate, occurrence, readOnly = false) {
    const work = !readOnly && !historyDate && d.st !== "Arquivada" && Model.canWork(user, d);
    const followUp = work && Model.canFollowUp(user, d, occurrence);
    const savedFollowUpNote = followUp && Model.hasFollowUpNote(user, d);
    const manage = !readOnly && !historyDate && d.st !== "Arquivada" && Model.canEdit(user, d);
    const completion = d.completions?.findLast(entry => entry.date === (historyDate || d.done));
    return dialogHead(d.serv, "#" + d.id + " · " + d.razao) + `<div class="dialog-body">
      <div class="row">${historyDate ? badge("Finalizada em " + date(historyDate), "green") : status(d)}${badge(d.pri, "neutral")}</div>
      ${agendaDate && !historyDate ? `<p class="event-date">${icon("calendar")} Na agenda de ${date(agendaDate)}</p>` : ""}
      <dl><div><dt>CNPJ</dt><dd>${esc(d.cnpj)}</dd></div><div><dt>Responsável</dt><dd>${esc(d.resp)}</dd></div>
      <div><dt>Prazo</dt><dd>${date(d.ag)}</dd></div><div><dt>Aberta por</dt><dd>${esc(d.n1)}</dd></div></dl>
      ${completion?.by ? `<p class="event-date">${icon("check")} Concluída por ${esc(completion.by)}</p>` : ""}
      ${Model.validLink(d.link) ? `<a href="${esc(d.link)}" target="_blank" rel="noopener noreferrer">Abrir no sistema interno ↗</a>` : ""}
      ${scheduleControls(d, readOnly ? "" : user, false)}
      <h3>Histórico de anotações (${d.notas.length})</h3>${history(d.notas, d.n1)}
      ${work ? `<form id="note-form" data-id="${d.id}" data-date="${esc(d.ag)}" data-occurrence="${esc(occurrence)}" data-revision="${d.revision || 0}"><label>Nova anotação${followUp && !savedFollowUpNote ? " (obrigatória ao reagendar)" : ""}<textarea rows="2" maxlength="3000" name="nota"></textarea></label>
      ${savedFollowUpNote ? '<p class="muted">Sua anotação de hoje já permite reagendar.</p>' : ""}
      <p class="form-error" role="alert"></p><div class="row"><button name="operation" value="note">Salvar anotação</button>
      ${followUp ? `<button name="operation" value="follow-up">Reagendar ${Model.followUpLabel(d.nivel)}</button>` : ""}
      <button class="primary" name="operation" value="${d.st === Model.statuses[1] ? "reopen" : "finish"}">${d.st === Model.statuses[1] ? "Reabrir" : "Concluir demanda"}</button></div></form>` : ""}
      ${manage ? `<div class="dialog-actions"><button class="danger-outline" data-action="confirm-delete" data-key="${d.id}" data-revision="${d.revision || 0}">Arquivar</button><button data-action="edit" data-key="${d.id}">Editar demanda</button></div>` : ""}</div>`;
  }
  // Monta os dados da empresa, suas demandas e o registro da prospecção.
  function clientDetail(c, user, historyDate, agendaDate, occurrence) {
    const linked = Model.clientDemands(c, user).filter(d => c.n1 !== user || d.n1 === user);
    const pending = linked.filter(d => d.st === Model.statuses[0])
      .sort((a, b) => Model.priorities.indexOf(a.pri) - Model.priorities.indexOf(b.pri) || a.ag.localeCompare(b.ag));
    const completed = linked.filter(d => d.st === Model.statuses[1])
      .sort((a, b) => (b.done || "").localeCompare(a.done || "") || b.id - a.id);
    const demandList = list => `<ul class="history">${list.map(d => `<li><button class="record-name" data-id="${d.id}">${esc(d.serv)}</button> ${status(d)} <small>${esc(d.nivel)}${d.done ? " · " + date(d.done) : ""}</small></li>`).join("")}</ul>`;
    return dialogHead(c.razao, "Prospecção · " + c.cnpj) + `<div class="dialog-body">
      ${agendaDate ? `<p class="event-date">${icon("calendar")} ${historyDate ? "Finalizada em" : "Na agenda de"} ${date(agendaDate)}</p>` : ""}
      <dl><div><dt>Responsável</dt><dd>${esc(c.n1)}</dd></div><div><dt>Próxima prospecção</dt><dd>${date(c.prox)}</dd></div></dl>
      ${agendaDate && c.prox !== agendaDate ? `<button class="text-button" data-action="show-next-date" data-target-day="${esc(c.prox)}">Ver próxima data no calendário ${icon("arrow")}</button>` : ""}
      ${scheduleControls(c, user, true)}
      <h3>Demandas em aberto</h3>${pending.length ? demandList(pending) : '<p class="muted">Nenhuma demanda em aberto.</p>'}
      <h3>Demandas concluídas</h3>${completed.length ? demandList(completed) : '<p class="muted">Nenhuma demanda concluída.</p>'}
      <h3>Análises anteriores</h3>${history(c.hist || [])}
      ${Model.canProspect(user, c) && !historyDate ? `<form id="client-form" data-client="${esc(c.cnpj)}" data-date="${esc(c.prox)}" data-occurrence="${esc(occurrence)}" data-revision="${c.revision || 0}"><label for="analysis">Análise</label><textarea id="analysis" name="analysis" rows="4" maxlength="3000" placeholder="Registre o que está em ordem e as pendências.">${esc(c.rasc)}</textarea>
        <p class="form-error" role="alert"></p><div class="row"><button type="button" data-action="create" data-client-key="${esc(c.cnpj)}">Abrir demanda pendente</button><button class="primary">Reagendar 1 mês</button></div></form>` : ""}</div>`;
  }
  function confirmDelete(d) {
    return dialogHead("Arquivar demanda?", "#" + d.id + " · " + d.serv) + `<div class="dialog-body"><p>O registro e as anotações ficarão disponíveis no portal.</p><p class="form-error" role="alert"></p><div class="dialog-actions"><button class="danger" data-action="delete" data-key="${d.id}" data-revision="${d.revision || 0}">Confirmar arquivamento</button></div></div>`;
  }
  const windowMessage = (title, message) => dialogHead(title) + `<div class="dialog-body"><p role="status">${esc(message)}</p></div>`;

  return { edit, details, clientDetail, confirmDelete, windowMessage };
})());
