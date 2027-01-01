// Catálogo de serviços usado na base fictícia de homologação.
const catalog = {
  N1: ["Demanda 2"],
  N2: ["Demanda 1", "Demanda 3", "Demanda 4", "Demanda 5",
    "Demanda 6", "Demanda 7", "Demanda 8",
    "Demanda 9", "Demanda 10"],
  N3: ["Demanda 11", "Demanda 12", "Demanda 13", "Demanda 14",
    "Demanda 15", "Demanda 16", "Demanda 17", "Demanda 18", "Demanda 19",
    "Demanda 20", "Demanda 21"]
};
const daily = { "Efetivo": 17, "Estagiário": 8 };

// Cria empresas, perfis, demandas e históricos fictícios para os testes.
function seed(now = new Date()) {
  function date(offset) {
    const value = new Date(now);
    value.setDate(value.getDate() + offset);
    return value.toLocaleDateString("sv-SE");
  }
  const staff = {
    Coordenador: { level: "C", category: "Efetivo", shift: "Integral" }
  };
  for (const [level, permanent, shifts] of [["N1", 2, ["Manhã", "Tarde"]], ["N2", 2, ["Manhã", "Tarde", "Manhã"]], ["N3", 1, ["Tarde"]]]) {
    for (let index = 0; index < permanent + shifts.length; index++) {
      staff[level + " · " + (index < permanent ? "Efetivo " + (index + 1) : "Estagiário " + (index + 1 - permanent))] = {
        level, category: index < permanent ? "Efetivo" : "Estagiário", shift: index < permanent ? "Integral" : shifts[index - permanent]
      };
    }
  }
  const assignments = Object.fromEntries(Object.keys(staff).map(name => [name, 0]));
  // Distribui as demandas fictícias considerando a capacidade dos funcionários.
  function assign(level) {
    const eligible = Object.keys(staff).filter(name => staff[name].level === level);
    eligible.sort((a, b) => assignments[a] / daily[staff[a].category] - assignments[b] / daily[staff[b].category]);
    assignments[eligible[0]]++;
    return eligible[0];
  }
  // Gera as empresas fictícias e suas prospecções.
  const clients = Array.from({ length: 1106 }, (_, index) => {
    const number = String(index + 1).padStart(4, "0");
    const n1 = assign("N1");
    return {
      razao: "Provedor fictício " + number, cnpj: "00.000.000/" + number + "-00", n1,
      prox: date(Math.floor(index / 60)), feita: date(-30),
      hist: [{ author: n1, text: "Primeira prospecção concluída. Demanda 1 aberta.", kind: "prospect", occurrence: date(-30), at: date(-30) + "T13:00:00.000Z" }]
    };
  });
  const otherServices = Object.entries(catalog).flatMap(([level, services]) =>
    services.filter(name => name !== "Demanda 1").map(name => ({ name, level })));
  // Gera demandas abertas e concluídas para simular o trabalho da Engenharia.
  const demands = Array.from({ length: 2000 }, (_, index) => {
    const client = clients[index % clients.length];
    const isCampaign = index < clients.length;
    const service = isCampaign ? { name: "Demanda 1", level: "N2" } : otherServices[(index - clients.length) % otherServices.length];
    const resp = assign(service.level);
    const completed = !isCampaign && index % 9 === 0;
    return {
      id: index + 1, razao: client.razao, cnpj: client.cnpj, n1: client.n1, resp, serv: service.name,
      nivel: service.level, pri: { N1: "Baixa", N2: "Média", N3: "Alta" }[service.level],
      st: completed ? "Concluída" : "Em andamento", ag: isCampaign ? date(0) : date(index % 25 - 8),
      done: completed ? date(-1) : undefined, link: "https://example.invalid/demandas/" + (index + 1),
      notas: [{ author: client.n1, kind: "opened", at: date(-30) + "T13:00:00.000Z", text: isCampaign
        ? "Demanda 1 aberta na primeira prospecção. Aguardando a declaração do provedor." : "Registro fictício para avaliação do piloto." }]
    };
  });
  return { clients, demands, staff, catalog, nextId: 2001 };
}
module.exports = { seed };
