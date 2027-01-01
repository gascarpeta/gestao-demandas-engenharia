// Calendário e agenda por funcionário.
Object.assign(View, (() => {
  const { esc, longDate } = View;

  function monthDates(month) {
    const first = new Date(month + "-01T12:00:00");
    const start = new Date(first);
    start.setDate(1 - start.getDay());
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return date.toLocaleDateString("sv-SE");
    });
  }
  // Monta o calendário mensal e os controles de seleção de data.
  function monthPicker(month, selected) {
    const first = new Date(month + "-01T12:00:00");
    const monthLabel = first.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    const today = Model.day();
    return `<aside class="month-picker" aria-label="Calendário mensal">
      <div class="month-heading"><strong>${esc(monthLabel)}</strong><div class="row"><button data-month="-1" aria-label="Mês anterior">‹</button><button data-month="1" aria-label="Próximo mês">›</button></div></div>
      <div class="month-grid">${["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map(day => `<span>${day}</span>`).join("")}
      ${monthDates(month).map(iso => {
        const classes = [!iso.startsWith(month) ? "other-month" : "", iso === today ? "is-today" : ""].join(" ");
        return `<button class="${classes}" data-date="${iso}" ${iso === today ? 'aria-current="date"' : ""} aria-label="${longDate(iso)} de ${iso.slice(0, 4)}" aria-pressed="${iso === selected}">${Number(iso.slice(-2))}</button>`;
      }).join("")}</div></aside>`;
  }
  // Exibe as atividades programadas por funcionário ou por nível da equipe.
  function agenda(person, dateValue, month, teamLevel) {
    const team = Boolean(teamLevel);
    const people = team ? Model.people(teamLevel) : [person];
    const selected = new Date(dateValue + "T12:00:00");
    return `<div class="agenda-toolbar"><div class="row"><button data-offset="0">Hoje</button><button data-offset="-1" aria-label="Dia útil anterior">‹</button><button data-offset="1" aria-label="Próximo dia útil">›</button><strong class="agenda-date">${longDate(dateValue)} de ${selected.getFullYear()}</strong></div>
      <div class="row">${team && Model.users[person] === "C" ? ["N1", "N2", "N3"].map(level => `<button data-level="${level}" aria-pressed="${level === teamLevel}">${level}</button>`).join("") : ""}</div></div>
      <div class="calendar-layout">${monthPicker(month, dateValue)}<div class="agenda-board"><div class="board-day"><span>${selected.toLocaleDateString("pt-BR", { weekday: "short" })}</span><strong>${selected.getDate()}</strong><span>Atividades do dia</span></div>
      <div class="agenda-grid" style="--columns:${people.length}">${people.map(user => {
        const slots = Model.agenda(user, dateValue);
        const entry = (item, finished, queued = false) => {
          const n1 = Boolean(item.prox);
          const rescheduled = !finished && (item.reschedules?.length || (n1 && (item.feita || item.hist?.length)));
          const label = (rescheduled ? "REAGENDADO - " : "") + (n1 ? item.razao : item.serv);
          return `<button class="agenda-item ${finished ? "finished-event" : queued ? "queued-event" : n1 ? "prospect-event" : "demand-event"}" ${n1 ? 'data-client="' + esc(item.cnpj) + '"' : 'data-id="' + item.id + '"'} ${finished ? 'data-history="' + dateValue + '"' : ""} data-calendar-event data-queued="${queued}">
          <span><strong>${esc(label)}</strong><small>${finished ? "Finalizada" : queued ? "Na fila · sem vaga no dia" : n1 ? "Prospecção" : esc(item.pri + " · " + item.razao)}</small><small class="agenda-open-tag" hidden>Janela aberta</small></span></button>`;
        };
        const completedEntries = slots.finished.filter(item => !item.prox).map(item => entry(item, true)).join("");
        const entries = slots.items.map(item => entry(item, false)).join("") + completedEntries;
        return `<section class="agenda-column"><div class="agenda-column-head"><span class="calendar-avatar" aria-hidden="true">${esc(user[0])}</span><div><h2>${esc(user)}</h2><p>${slots.items.length} na agenda · ${slots.finished.length} finalizadas</p></div></div>
          <div class="agenda-items">${entries || '<p class="empty-day">Sem atividades neste dia.</p>'}
          ${slots.queued ? `<details class="agenda-queue"><summary>${slots.queued} na fila</summary>${slots.waiting.map(item => entry(item, false, true)).join("")}</details>` : ""}</div></section>`;
      }).join("")}</div></div></div>`;
  }

  return { agenda };
})());
