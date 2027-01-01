// Define o conteúdo visual das telas, menus, tabelas, formulários e janelas.
const View = (() => {
  // Ícones usados nos menus e nos controles da interface.
  const paths = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    list: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6m-6 4h6m-6 4h4"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
    team: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 014-4h4a4 4 0 014 4v2M16 5a3 3 0 010 6m2 3a4 4 0 013 4v2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3h.01"/>',
    search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>'
  };
  const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>';
  // Exibe textos de forma segura, inclusive anotações digitadas pelos funcionários.
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const date = value => value?.split("-").reverse().join("/") || "—";
  const longDate = value => {
    const label = new Date(value + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
    return label[0].toLocaleUpperCase("pt-BR") + label.slice(1);
  };
  // Nomes das telas que aparecem no menu lateral.
  const names = { dashboard: ["Visão geral", "grid"], demands: ["Demandas", "list"], portal: ["Portal de demandas", "search"], agenda: ["Minha agenda", "calendar"], team: ["Agenda da equipe", "team"], staff: ["Equipe e planilha", "team"], monitoring: ["Monitoramento", "alert"] };
  const descriptions = {
    demands: "Consulte e gerencie as demandas do seu perfil.",
    portal: "Consulte todas as demandas e seus históricos.",
    staff: "Gerencie a equipe, redistribua demandas e importe alterações da planilha.",
    agenda: "Acompanhe as atividades atribuídas a você.",
    team: "Consulte a programação por nível e responsável.",
    monitoring: "Acompanhe a disponibilidade, o tempo de resposta e as ocorrências da equipe."
  };
  const options = (values, selected) => values.map(value => '<option' + (value === selected ? " selected" : "") + '>' + esc(value) + '</option>').join("");
  const create = '<button class="primary" data-action="create">' + icon("plus") + ' Nova demanda</button>';
  const empty = message => '<div class="empty">' + icon("list") + '<p>' + message + '</p></div>';
  function header(page, user) {
    const n1 = Model.users[user] === "N1";
    const coordinatorReport = Model.users[user] === "C" && page === "demands";
    const description = coordinatorReport
      ? "Acompanhe os indicadores de serviços e gere extratos de demandas."
      : n1 && page === "demands"
      ? "Acompanhe as pendências que você abriu para as empresas da sua agenda de hoje."
      : page === "demands" && Model.levels.includes(Model.users[user])
      ? "Consulte todas as pendências das empresas previstas na sua agenda de trabalho."
      : descriptions[page];
    return `<div class="page-heading"><div><h1 tabindex="-1">${names[page][0]}</h1><p>${description}</p></div>${n1 ? create : ""}</div>`;
  }
  // Mostra os módulos liberados para cada perfil.
  function navigation(page, user) {
    return Object.entries(names).filter(([key]) => ["staff", "monitoring"].includes(key) ? Model.users[user] === "C" : key !== "agenda" || Model.users[user] !== "C")
      .map(([key, [label, symbol]]) => `<button data-page="${key}" ${page === key ? 'aria-current="page"' : ""}>${icon(symbol)} ${label}</button>`).join("");
  }
  function badge(text, color) {
    return `<span class="badge ${color}"><i></i>${esc(text)}</span>`;
  }
  function status(d, today) {
    const label = Model.statusOf(d, today);
    const colors = { "Arquivada": "neutral", "Concluída": "green", "Atrasada": "red", "Em andamento": "blue" };
    return badge(label, colors[label]);
  }
  return { icon, esc, date, longDate, names, options, header, navigation, badge, status, empty };
})();
