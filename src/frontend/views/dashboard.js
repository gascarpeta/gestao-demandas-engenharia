// Tela inicial e atalhos do perfil.
Object.assign(View, (() => {
  const { icon } = View;

  // Apresenta os atalhos da tela de visão geral do perfil.
  function dashboard(user) {
    const profile = Model.users[user];
    const modules = [
      ["Demandas", profile === "C" ? "Consulte os indicadores e emita relatórios por serviço." : "Consulte e acompanhe suas demandas de engenharia.", "list", 'data-filter=""'],
      ["Portal de demandas", "Pesquise demandas e consulte seus históricos.", "search", 'data-action="overview-portal"']
    ];
    if (profile !== "C") modules.push(["Minha agenda", "Veja suas atividades e registre os retornos.", "calendar", 'data-page="agenda"']);
    modules.push(["Agenda da equipe", "Consulte a programação por nível e responsável.", "team", 'data-page="team"']);
    if (profile === "N1") modules.push(["Nova demanda", "Registre uma pendência e encaminhe à equipe.", "plus", 'data-action="create"']);
    if (profile === "C") modules.push(["Equipe e planilha", "Gerencie perfis, redistribua tarefas e importe alterações.", "layers", 'data-page="staff"']);
    if (profile === "C") modules.push(["Monitoramento", "Acompanhe a operação, desempenho e ocorrências.", "alert", 'data-page="monitoring"']);

    return `<header class="home-intro"><h1 tabindex="-1">Bem-vindo à Gestão de demandas da Engenharia</h1>
      <p>Acesse as demandas, agendas e ferramentas disponíveis para o seu perfil.</p></header>
      <section class="home-modules" aria-label="Módulos da Engenharia">
        ${modules.map(([title, description, symbol, action]) => `<button type="button" class="home-module" ${action}>
          ${icon(symbol)}<strong>${title}</strong><span>${description}</span>
        </button>`).join("")}
      </section>`;
  }

  return { dashboard };
})());
