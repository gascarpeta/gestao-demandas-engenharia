"use strict";
// Regras da Engenharia: prazos, responsáveis, agenda e movimentações das demandas.
class DemandRevisionConflict extends Error {
  constructor(message) {
    super(message);
    this.name = "DemandRevisionConflict";
  }
}

function checkRecordRevision(record, expectedRevision, message) {
  if (expectedRevision === undefined) return;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Informe uma revisão válida.");
  if ((record.revision || 0) !== expectedRevision) throw new DemandRevisionConflict(message);
}

function createModel(initialState, persist, storage = { getItem() { return null; }, setItem() {}, removeItem() {} }) {
  const users = Object.create(null);
  const priorities = ["Alta", "Média", "Baixa"];
  const levels = ["N1", "N2", "N3"];
  // Prazo de retorno em dias úteis para os níveis N2 e N3.
  const followUpDays = { N2: 8, N3: 5 };
  const followUpLabel = level => level === "N1" ? "1 mês" : followUpDays[level] + " dias úteis";
  const services = {
    "DEMANDA 1": { nivel: "N2", pri: "Média" },
    "DEMANDA 11": { nivel: "N3", pri: "Alta" },
    "DEMANDA 3": { nivel: "N2", pri: "Média" }
  };
  const statuses = ["Em andamento", "Concluída", "Arquivada"];
  const limit = 17;
  const key = "engenharia.piloto.v1";
  const iso = date => date.toLocaleDateString("sv-SE");
  const saoPauloDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
  const day = (offset = 0) => {
    const today = saoPauloDate.format(new Date());
    if (!offset) return today;
    const date = new Date(today + "T12:00:00");
    date.setDate(date.getDate() + offset);
    return iso(date);
  };
  function nextMonth(value) {
    const date = new Date(value + "T12:00:00");
    const original = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(last, original));
    return iso(date);
  }
  const fixedHolidays = new Set(["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-25"]);
  const goodFridays = new Map();
  function goodFriday(year) {
    if (!goodFridays.has(year)) {
      const a = year % 19, b = Math.floor(year / 100), c = year % 100;
      const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
      const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
      const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
      const m = Math.floor((a + 11 * h + 22 * l) / 451);
      const date = new Date(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, (h + l - 7 * m + 114) % 31 - 1, 12);
      goodFridays.set(year, iso(date));
    }
    return goodFridays.get(year);
  }
  function isBusinessDay(value) {
    const date = new Date(typeof value === "string" ? value + "T12:00:00" : value);
    const key = iso(date);
    const year = date.getFullYear();
    return date.getDay() % 6 !== 0 && !fixedHolidays.has(key.slice(5)) &&
      !(year >= 2024 && key.slice(5) === "11-20") && key !== goodFriday(year);
  }
  function nextBusinessDay(value) {
    return isBusinessDay(value) ? value : moveBusinessDay(value, 1);
  }
  function businessDay(offset) {
    return moveBusinessDay(nextBusinessDay(day()), offset);
  }
  function moveBusinessDay(value, offset) {
    const date = new Date(value + "T12:00:00");
    const step = Math.sign(offset);
    while (offset) {
      date.setDate(date.getDate() + step);
      if (isBusinessDay(date)) offset -= step;
    }
    return iso(date);
  }
  const people = level => Object.keys(users).filter(user => users[user] === level);
  let state;
  function replaceState(data) {
    state = data;
    for (const name of Object.keys(users)) delete users[name];
    for (const [name, employee] of Object.entries(data.staff)) users[name] = employee.level;
  }
  replaceState(initialState);
  for (const [level, names] of Object.entries(state.catalog)) {
    for (const name of names) services[name] = { nivel: level, pri: { N1: "Baixa", N2: "Média", N3: "Alta" }[level] };
  }
  // Capacidade usada para organizar e distribuir demandas entre efetivos e estagiários.
  const capacity = (user, data = state) => data.staff[user]?.category === "Estagiário" ? 8 : 17;
  function addEmployee({ name, level, category, shift }, actor) {
    name = clean(name);
    if (users[actor] !== "C") throw new Error("Cadastro disponível para a coordenação.");
    if (name.length < 2 || name.length > 90 || /[\r\n]/.test(name) || ["__proto__", "constructor", "prototype"].includes(name)) throw new Error("Informe um nome válido.");
    if (!levels.includes(level) || !["Estagiário", "Efetivo"].includes(category) || !["Manhã", "Tarde", "Integral"].includes(shift)) throw new Error("Confira nível, vínculo e turno.");
    if (Object.keys(state.staff).some(existing => existing.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) throw new Error("Já existe um perfil com esse nome.");
    change(next => { next.staff[name] = { level, category, shift }; }, { staff: true });
  }
  // Salva somente as partes alteradas e mantém os demais registros disponíveis.
  function change(update, { demands, clients, staff, distribution } = {}) {
    const next = { ...state };
    if (demands) {
      const ids = new Set(demands);
      next.demands = state.demands.map(d => ids.has(d.id) ? structuredClone(d) : d);
    }
    if (clients) {
      const keys = new Set(clients);
      next.clients = state.clients.map(c => keys.has(c.cnpj) ? structuredClone(c) : c);
    }
    if (staff) next.staff = { ...state.staff };
    if (distribution) next.lastDistribution = { ...state.lastDistribution };
    update(next);
    persist(next);
    replaceState(next);
  }
  const visible = user => state.demands.filter(d => users[user] === "C" || d.n1 === user || d.resp === user);
  // Permissões para editar, trabalhar e consultar as demandas conforme o perfil.
  const canEdit = (user, d) => users[user] === "C" || (users[user] === "N1" && d.n1 === user);
  const canWork = (user, d) => users[user] === "C" ||
    (levels.includes(users[user]) && users[user] === users[d.resp]);
  const canProspect = (user, client) => users[user] === "N1" && users[client?.n1] === "N1";
  const clientDemands = (client, user) => (canProspect(user, client) ? state.demands : visible(user))
    .filter(d => d.cnpj === client.cnpj);
  const statusOf = (d, today = day()) => d.st === statuses[0] && d.ag && d.ag < today ? "Atrasada" : d.st;
  const loadFor = user => state.demands.filter(d => d.resp === user && d.st === statuses[0]).length;
  const logEntry = (author, text, kind = "note") => ({ author, text, kind, at: new Date().toISOString() });
  const canFollowUp = (user, demand, occurrence = day()) => canWork(user, demand) &&
    demand.st === statuses[0] && validDate(occurrence) &&
    demand.ag <= occurrence && levels.includes(demand.nivel);
  const clean = value => typeof value === "string" ? value.trim() : "";
  // Confere se há uma anotação do funcionário feita hoje após o último reagendamento.
  function hasFollowUpNote(user, demand) {
    const today = day();
    const lastMove = Date.parse(demand.reschedules?.at(-1)?.at);
    return demand.notas.some(note => {
      if (note?.kind !== "note" || note.author !== user || !clean(note.text)) return false;
      const writtenAt = Date.parse(note.at);
      return Number.isFinite(writtenAt) && (!Number.isFinite(lastMove) || writtenAt > lastMove) &&
        saoPauloDate.format(writtenAt) === today;
    });
  }
  const missingRescheduleNote = "Escreva uma nova anotação antes de reagendar.";
  const demandLabel = name => name[0] + name.slice(1).toLowerCase();
  function serviceRule(value) {
    const name = clean(value).toLocaleUpperCase("pt-BR").replace(/\s+/g, " ").replace(/\s*\/\s*/g, "/");
    return Object.hasOwn(services, name) ? { name: demandLabel(name), ...services[name] } : undefined;
  }
  // Evita abrir o mesmo serviço para a mesma empresa enquanto já existir uma demanda em andamento.
  function demandIdentity(demand) {
    const service = (serviceRule(demand.serv)?.name || clean(demand.serv)).normalize("NFD")
      .replace(/\p{Diacritic}/gu, "").toLocaleUpperCase("pt-BR").replace(/\s+/g, " ").replace(/\s*\/\s*/g, "/");
    return JSON.stringify([companyKey(demand.cnpj), service]);
  }
  function duplicateDemand(existing) {
    const error = new Error(`Já existe uma demanda deste serviço em aberto para o mesmo provedor (#${existing.id}). Consulte a demanda existente.`);
    error.name = "DuplicateDemandError";
    error.demandId = existing.id;
    return error;
  }
  function checkOpenDuplicate(demand, excludedId) {
    const company = companyKey(demand.cnpj);
    const identity = demandIdentity(demand);
    const duplicate = state.demands.find(record => record.id !== excludedId && record.st === statuses[0] &&
      companyKey(record.cnpj) === company && demandIdentity(record) === identity);
    if (duplicate) throw duplicateDemand(duplicate);
  }
  const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
    const date = new Date(value + "T00:00:00Z");
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  function saveDemand(fields, user, id, expectedRevision) {
    const previous = state.demands.find(d => d.id === id);
    const { resp } = fields;
    const [nota, razao, rawCnpj, rawService, ag, link] =
      ["nota", "razao", "cnpj", "serv", "ag", "link"].map(field => clean(fields[field]));
    const rule = serviceRule(rawService);
    const serv = rule?.name ?? rawService;
    const nivel = rule?.nivel ?? clean(fields.nivel);
    const pri = rule?.pri ?? clean(fields.pri);
    const cnpj = rawCnpj.toUpperCase();
    const data = { razao, cnpj, serv, nivel, pri, ag, link };
    if (!levels.includes(nivel) || !priorities.includes(pri)) throw new Error("Confira o nível e a prioridade.");
    if (id && !previous) throw new Error("Esta demanda já foi excluída.");
    const eligible = people(nivel);
    if (!data.razao || !data.cnpj || !data.serv || !data.ag || (!previous && !nota)) {
      throw new Error("Preencha os campos obrigatórios.");
    }
    if (!/^(?:[A-Z0-9]{12}\d{2}|[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2})$/.test(cnpj)) {
      throw new Error("Informe um CNPJ com 14 caracteres, com ou sem pontuação. Os dois últimos devem ser números.");
    }
    if (!validDate(ag)) throw new Error("Informe um prazo com uma data válida.");
    if (razao.length > 160 || serv.length > 160 || nota.length > 3000) throw new Error("Confira o limite de tamanho dos campos.");
    data.cnpj = cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(\d{2})$/, "$1.$2.$3/$4-$5");
    if (!validLink(data.link)) throw new Error("Informe um link HTTP ou HTTPS válido.");
    if (previous ? !canEdit(user, previous) : users[user] !== "N1") throw new Error("Este perfil não pode salvar a demanda.");
    if (previous) checkRecordRevision(previous, expectedRevision,
      "Esta demanda foi alterada em outra aba. Feche a edição e abra a versão atual para continuar.");
    if (previous && ag !== previous.ag && !nota) throw new Error(missingRescheduleNote);
    if (!previous || (previous.st === statuses[0] && demandIdentity(previous) !== demandIdentity(data))) {
      checkOpenDuplicate(data, id);
    }
    if (resp && previous && users[user] === "C" && !eligible.includes(resp)) throw new Error("Selecione um responsável do nível escolhido.");
    const assigned = previous && ((users[user] === "C" && resp) || (eligible.includes(previous.resp) && previous.resp));
    const responsible = assigned || eligible.sort((a, b) => loadFor(a) / capacity(a) - loadFor(b) / capacity(b))[0];
    change(next => {
      if (previous) {
        const record = next.demands.find(d => d.id === id);
        Object.assign(record, data, { resp: responsible, revision: (previous.revision || 0) + 1 });
        if (nota) record.notas.push(logEntry(user, nota));
      }
      else {
        next.demands.unshift({ ...data, id: next.nextId++, resp: responsible || "", n1: user, st: statuses[0], revision: 0, notas: [logEntry(user, nota, "opened")] });
      }
    }, { demands: previous ? [id] : [] });
  }
  function validLink(link) {
    try {
      return ["http:", "https:"].includes(new URL(link).protocol);
    } catch {
      return false;
    }
  }
  function work(id, user, action, note = "", expectedDate, occurrence = day(), expectedRevision) {
    const current = state.demands.find(d => d.id === id);
    if (!current || !canWork(user, current)) throw new Error("Este perfil não pode executar essa ação.");
    if (!["note", "finish", "reopen", "follow-up"].includes(action)) throw new Error("Ação inválida.");
    checkRecordRevision(current, expectedRevision, "A demanda foi atualizada. Reabra o cartão para conferir a versão atual.");
    if (current.st === "Arquivada") throw new DemandRevisionConflict("A demanda já está arquivada.");
    if ((action === "finish" && current.st === statuses[1]) || (action === "reopen" && current.st === statuses[0])) {
      throw new DemandRevisionConflict("O status já mudou. Abra a demanda novamente para ver a versão atual.");
    }
    if (action === "reopen") checkOpenDuplicate(current, id);
    note = clean(note);
    if (action === "note" && !note) throw new Error("Escreva uma anotação.");
    if (note.length > 3000) throw new Error("A anotação deve ter até 3.000 caracteres.");
    let nextDate;
    if (action === "follow-up") {
      if (expectedDate !== current.ag) {
        throw new DemandRevisionConflict("A demanda foi atualizada. Reabra o cartão para conferir o prazo atual.");
      }
      if (current.st !== statuses[0]) throw new DemandRevisionConflict("A demanda já foi concluída ou arquivada.");
      if (!canFollowUp(user, current, occurrence)) throw new Error("Use a data atual do cartão na agenda para registrar o retorno.");
      if (!note && !hasFollowUpNote(user, current)) throw new Error(missingRescheduleNote);
      nextDate = current.nivel === "N1" ? nextBusinessDay(nextMonth(occurrence)) :
        moveBusinessDay(occurrence, followUpDays[current.nivel]);
    }
    change(next => {
      const d = next.demands.find(item => item.id === id);
      if (note) d.notas.push(logEntry(user, note));
      d.revision = (d.revision || 0) + 1;
      if (nextDate) {
        d.reschedules = [...(d.reschedules || []), {
          from: d.ag, to: nextDate, by: user, on: occurrence, at: new Date().toISOString(), resp: d.resp, kind: "follow-up"
        }];
        d.ag = nextDate;
      }
      if (action === "finish") {
        const completion = { date: day(), resp: d.resp, by: user };
        d.completions = [...(d.completions || []), completion];
        Object.assign(d, { st: statuses[1], done: completion.date });
      }
      if (action === "reopen" && d.done && !d.completions) d.completions = [{ date: d.done, resp: d.resp }];
      if (action === "reopen") Object.assign(d, { st: statuses[0], done: undefined });
    }, { demands: [id] });
    return nextDate;
  }
  // Redistribui demandas entre funcionários do mesmo nível, considerando a carga de cada um.
  function redistribute({ origin, destinations, ids, all, excludedIds = [], reason }, actor) {
    if (users[actor] !== "C") throw new Error("Só a coordenação pode redistribuir demandas.");
    const level = users[origin];
    if (!levels.includes(level) || !Array.isArray(destinations) || !destinations.length ||
      new Set(destinations).size !== destinations.length || destinations.some(name => name === origin || users[name] !== level)) {
      throw new Error("Escolha responsáveis diferentes, todos do nível de origem.");
    }
    reason = clean(reason);
    if (reason.length > 3000) throw new Error("O motivo deve ter até 3.000 caracteres.");
    if (all !== true && (all !== false || !Array.isArray(ids) || !ids.length || !ids.every(Number.isSafeInteger) || new Set(ids).size !== ids.length)) {
      throw new Error("Selecione as demandas que deseja redistribuir.");
    }
    if (all && (!Array.isArray(excludedIds) || !excludedIds.every(Number.isSafeInteger) || new Set(excludedIds).size !== excludedIds.length)) {
      throw new Error("Confira as demandas desmarcadas e tente novamente.");
    }
    const selection = new Set(all ? excludedIds : ids);
    const open = state.demands.filter(d => d.resp === origin && d.nivel === level && d.st === statuses[0]);
    const tasks = open.filter(d => selection.has(d.id) !== all)
      .sort((a, b) => priorities.indexOf(a.pri) - priorities.indexOf(b.pri) || a.ag.localeCompare(b.ag) || a.id - b.id);
    const matched = all ? open.length - tasks.length : tasks.length;
    if (!tasks.length || matched !== selection.size) throw new Error("A seleção mudou. Confira as demandas em aberto e tente novamente.");

    const loads = new Map(destinations.map(name => [name, { total: loadFor(name), moved: 0 }]));
    const assignments = new Map();
    for (const task of tasks) {
      const destination = destinations.reduce((lowest, name) =>
        loads.get(name).total / capacity(name) < loads.get(lowest).total / capacity(lowest) ? name : lowest);
      assignments.set(task.id, destination);
      loads.get(destination).total++;
      loads.get(destination).moved++;
    }
    change(next => {
      for (const task of next.demands) {
        const destination = assignments.get(task.id);
        if (!destination) continue;
        task.resp = destination;
        task.revision = (task.revision || 0) + 1;
        task.notas.push({ ...logEntry(actor, `Responsável alterado de ${origin} para ${destination}.${reason ? "\nMotivo: " + reason : ""}`, "redistributed"),
          from: origin, to: destination, reason });
      }
    }, { demands: assignments.keys() });
    return { total: tasks.length, destinations: destinations.map(name => ({ name, count: loads.get(name).moved })).filter(item => item.count) };
  }
  function distributionStats(level, data = state) {
    const today = businessDay(0);
    const team = new Map(Object.entries(data.staff).filter(([, employee]) => employee.level === level)
      .map(([name, employee]) => [name, { name, ...employee, open: 0, due: 0, capacity: capacity(name, data) }]));
    for (const task of data.demands) {
      const employee = team.get(task.resp);
      if (task.nivel !== level) continue;
      if (employee && task.st === statuses[0]) {
        employee.open++;
        if (!task.ag || task.ag <= today) employee.due++;
      }
      const done = task.completions?.filter(entry => entry.date === today).map(entry => entry.resp)
        ?? (task.done === today ? [task.resp] : []);
      const booked = new Set([...done, ...(task.reschedules || [])
        .filter(move => move.kind === "follow-up" && move.on === today).map(move => move.resp)]);
      for (const name of booked) if (team.has(name)) team.get(name).due++;
    }
    if (level === "N1") {
      for (const client of data.clients) {
        const employee = team.get(client.n1);
        if (employee && (client.prox <= today || client.feita === today || client.hist?.some(entry => entry.occurrence === today))) employee.due++;
      }
    }
    return { today, team: [...team.values()], undo: Boolean(data.lastDistribution?.[level]) };
  }
  function distributionPlan({ level, ids, assignments = [], automatic = false }, actor) {
    if (users[actor] !== "C") throw new Error("Só a coordenação pode redistribuir demandas.");
    if (!levels.includes(level) || !Array.isArray(ids) || !ids.length || !ids.every(Number.isSafeInteger) ||
      new Set(ids).size !== ids.length || !Array.isArray(assignments)) throw new Error("Selecione demandas válidas de um único nível.");
    const selected = new Set(ids);
    const { today, team } = distributionStats(level);
    const loads = new Map(team.map(employee => [employee.name, { ...employee, before: employee.open, beforeDue: employee.due }]));
    const manual = new Map();
    for (const entry of assignments) {
      if (!selected.has(entry?.id) || manual.has(entry.id) || !loads.has(entry.to)) {
        throw new Error("Confira as atribuições e escolha responsáveis do mesmo nível.");
      }
      manual.set(entry.id, entry.to);
    }
    const tasks = state.demands.filter(task => selected.has(task.id) && task.st === statuses[0] && task.nivel === level)
      .sort((a, b) => priorities.indexOf(a.pri) - priorities.indexOf(b.pri) ||
        (a.ag || today).localeCompare(b.ag || today) || a.id - b.id);
    if (tasks.length !== ids.length) throw new Error("A seleção contém demandas que mudaram de nível ou já foram encerradas.");

    const moves = [];
    function adjust(task, name, change) {
      const employee = loads.get(name);
      if (!employee) return;
      employee.open += change;
      if (!task.ag || task.ag <= today) employee.due += change;
    }
    function assign(task, target) {
      adjust(task, target, 1);
      if (target !== task.resp || !task.ag) moves.push({ id: task.id, serv: task.serv, razao: task.razao, from: task.resp, to: target,
        ag: task.ag || today });
    }
    const automaticTasks = automatic ? tasks.filter(task => !manual.has(task.id)) : [];
    for (const task of tasks) if (manual.has(task.id) || automatic) adjust(task, task.resp, -1);
    for (const task of tasks) if (manual.has(task.id)) assign(task, manual.get(task.id));
    if (automaticTasks.length && !loads.size) throw new Error("Cadastre colaboradores neste nível para distribuir as demandas.");
    const available = new Map([...loads.keys()].map(name => [name, 0]));
    const previousOwners = new Map();
    for (const task of automaticTasks) previousOwners.set(task.resp, (previousOwners.get(task.resp) || 0) + 1);
    const employees = [...loads.values()];
    // Calcula a carga proporcional final e mantém os responsáveis atuais sempre que possível.
    for (const task of automaticTasks) {
      const target = employees.reduce((a, b) => {
        const score = employee => (employee.open + available.get(employee.name) + 1) / employee.capacity;
        const canKeep = employee => (previousOwners.get(employee.name) || 0) > available.get(employee.name);
        return score(b) < score(a) || (score(b) === score(a) && canKeep(b) && !canKeep(a)) ? b : a;
      });
      available.set(target.name, available.get(target.name) + 1);
    }
    const remaining = [];
    for (const task of automaticTasks) {
      if (available.get(task.resp) > 0) {
        assign(task, task.resp);
        available.set(task.resp, available.get(task.resp) - 1);
      } else remaining.push(task);
    }
    for (const task of remaining) {
      const target = employees.filter(employee => available.get(employee.name) > 0).sort((a, b) =>
        (a.due + 1) / a.capacity - (b.due + 1) / b.capacity ||
        (a.open + 1) / a.capacity - (b.open + 1) / b.capacity || a.name.localeCompare(b.name))[0];
      assign(task, target.name);
      available.set(target.name, available.get(target.name) - 1);
    }
    if (!moves.length && !automatic) throw new Error("Nenhuma demanda mudaria de responsável.");
    return { moves, selected: tasks.length, loads: [...loads.values()].map(({ name, category, capacity, before, open, beforeDue, due }) =>
      ({ name, category, capacity, before, after: open, beforeDue, afterDue: due })) };
  }
  function applyDistribution({ level, assignments, reason }, actor) {
    reason = clean(reason);
    if (reason.length > 3000) throw new Error("O motivo deve ter até 3.000 caracteres.");
    if (!Array.isArray(assignments)) throw new Error("Confira a prévia da distribuição.");
    const { moves } = distributionPlan({ level, assignments, ids: assignments.map(entry => entry?.id) }, actor);
    const byId = new Map(moves.map(move => [move.id, move]));
    change(next => {
      const entries = [];
      for (const task of next.demands) {
        const move = byId.get(task.id);
        if (!move) continue;
        const previousDate = task.ag || "";
        task.resp = move.to;
        task.ag = move.ag;
        task.revision = (task.revision || 0) + 1;
        task.notas.push({ ...logEntry(actor, `Responsável alterado de ${move.from || "Sem responsável"} para ${move.to}.${reason ? "\nMotivo: " + reason : ""}`, "redistributed"),
          from: move.from || "", to: move.to, reason });
        entries.push({ id: task.id, from: move.from, to: move.to, revision: task.revision, previousDate });
      }
      (next.lastDistribution ??= {})[level] = entries;
    }, { demands: byId.keys(), distribution: true });
    return moves.length;
  }
  // Desfaz a última distribuição se as demandas ainda estiverem nas mesmas condições.
  function undoDistribution(level, actor) {
    if (users[actor] !== "C" || !levels.includes(level)) throw new Error("Só a coordenação pode desfazer uma distribuição.");
    const entries = state.lastDistribution?.[level];
    if (!entries?.length) throw new Error("Nenhuma distribuição para desfazer neste nível.");
    const tasks = new Map(state.demands.map(task => [task.id, task]));
    for (const entry of entries) {
      const task = tasks.get(entry.id);
      if (task?.resp !== entry.to || task.revision !== entry.revision || task.st !== statuses[0] || task.nivel !== level) {
        throw new DemandRevisionConflict("Uma demanda mudou após a distribuição. Nenhuma alteração foi desfeita.");
      }
    }
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    change(next => {
      for (const task of next.demands) {
        const entry = byId.get(task.id);
        if (!entry) continue;
        task.resp = entry.from;
        if (Object.hasOwn(entry, "previousDate")) task.ag = entry.previousDate;
        task.revision++;
        task.notas.push({ ...logEntry(actor, `Distribuição desfeita. Responsável restaurado para ${entry.from || "Sem responsável"}.`, "redistributed"),
          from: entry.to, to: entry.from || "", reversed: true });
      }
      delete next.lastDistribution[level];
    }, { demands: byId.keys(), distribution: true });
    return entries.length;
  }
  // Arquiva uma demanda e preserva seu histórico para consulta.
  function remove(id, user, expectedRevision) {
    const demand = state.demands.find(d => d.id === id);
    if (!demand || !canEdit(user, demand)) throw new Error("Este perfil não pode excluir a demanda.");
    checkRecordRevision(demand, expectedRevision, "A demanda foi atualizada. Reabra o cartão antes de arquivar.");
    if (demand.st === "Arquivada") throw new DemandRevisionConflict("Esta demanda já está arquivada.");
    change(next => {
      const record = next.demands.find(d => d.id === id);
      record.st = "Arquivada";
      record.revision = (record.revision || 0) + 1;
      record.notas.push(logEntry(user, "Demanda arquivada."));
    }, { demands: [id] });
  }
  // Confere todas as alterações da planilha antes de aplicar os registros ao sistema.
  function applySheet(rows, actor) {
    if (users[actor] !== "C") throw new Error("Importação disponível para a coordenação.");
    const byId = new Map(state.demands.map(d => [d.id, d]));
    const seen = new Set();
    const changes = [];
    const issues = [];
    let staleRows = 0;
    for (const row of rows) {
      const d = byId.get(row.id);
      if (!d || seen.has(row.id)) { issues.push("#" + row.id + " inexistente ou repetida"); continue; }
      seen.add(row.id);
      if (d.st === row.status && d.resp === row.owner && d.ag === row.date && !row.note) continue;
      if (row.version !== (d.revision || 0)) { staleRows++; issues.push("#" + row.id + " teve outra edição"); continue; }
      if (d.st === "Arquivada" || !statuses.slice(0, 2).includes(row.status) ||
        users[row.owner] !== d.nivel || !validDate(row.date) || row.note.length > 3000) {
        issues.push("#" + row.id + " tem status, responsável, prazo ou anotação inválidos");
        continue;
      }
      if (d.ag !== row.date && !row.note) {
        issues.push("#" + row.id + " precisa de uma nova anotação para alterar o prazo");
        continue;
      }
      changes.push(row);
    }
    if (issues.length) {
      const ErrorType = staleRows === issues.length ? DemandRevisionConflict : Error;
      throw new ErrorType(issues.slice(0, 8).join(". ") + ". Baixe uma cópia atual e revise as linhas. Nenhuma alteração foi aplicada.");
    }
    if (!changes.length) return 0;
    // Considera o estado final da importação, inclusive demandas concluídas na mesma planilha.
    const reopening = changes.filter(row => row.status === statuses[0] && byId.get(row.id).st !== statuses[0]);
    if (reopening.length) {
      const changedStatuses = new Map(changes.map(row => [row.id, row.status]));
      const openByIdentity = new Map();
      for (const demand of state.demands) {
        if (demand.st === statuses[0] && (changedStatuses.get(demand.id) ?? demand.st) === statuses[0]) {
          openByIdentity.set(demandIdentity(demand), demand);
        }
      }
      for (const row of reopening) {
        const demand = byId.get(row.id);
        const identity = demandIdentity(demand);
        if (openByIdentity.has(identity)) throw duplicateDemand(openByIdentity.get(identity));
        openByIdentity.set(identity, demand);
      }
    }
    change(next => {
      const records = new Map(next.demands.map(d => [d.id, d]));
      for (const row of changes) {
        const d = records.get(row.id);
        const oldStatus = d.st;
        Object.assign(d, { resp: row.owner, ag: row.date, st: row.status, revision: row.version + 1 });
        if (row.status !== oldStatus) {
          d.done = row.status === "Concluída" ? day() : undefined;
          if (d.done) d.completions = [...(d.completions || []), { by: actor, date: d.done, resp: d.resp }];
        }
        d.notas.push(logEntry(actor, row.note || "Demanda atualizada pela planilha."));
      }
    }, { demands: changes.map(row => row.id) });
    return changes.length;
  }
  const draftKey = (cnpj, user) => key + ".draft." + JSON.stringify([user, cnpj]);
  function saveDraft(cnpj, user, text, expectedDate) {
    const client = state.clients.find(c => c.cnpj === cnpj);
    if (!canProspect(user, client)) throw new Error("Este perfil não pode editar a análise.");
    if (expectedDate !== undefined && client.prox !== expectedDate) {
      throw new Error("A prospecção mudou em outra aba. Abra a agenda atual para salvar a análise.");
    }
    storage.setItem(draftKey(cnpj, client.n1), text);
  }
  function prospect(cnpj, user, text, expectedDate, occurrence = day(), expectedRevision) {
    const client = state.clients.find(c => c.cnpj === cnpj);
    text = clean(text);
    if (!canProspect(user, client)) throw new Error("Este perfil não pode executar a prospecção.");
    checkRecordRevision(client, expectedRevision, "Esta prospecção foi atualizada. Reabra o cartão para conferir os dados atuais.");
    if (!text) throw new Error("Escreva a análise antes de reagendar.");
    if (text.length > 3000) throw new Error("A análise deve ter até 3.000 caracteres.");
    if ((expectedDate !== undefined && client.prox !== expectedDate) || client.feita === occurrence) {
      throw new DemandRevisionConflict("Esta prospecção já foi reagendada. Abra a agenda atual para conferir a nova data.");
    }
    if (!validDate(occurrence) || occurrence < client.prox) {
      throw new Error("Abra a prospecção na data programada para registrar a próxima visita.");
    }
    change(next => {
      const c = next.clients.find(item => item.cnpj === cnpj);
      c.hist = [...(c.hist || []), { ...logEntry(user, text, "prospect"), occurrence }];
      Object.assign(c, { rasc: "", feita: occurrence, prox: nextMonth(occurrence), revision: (c.revision || 0) + 1 });
    }, { clients: [cnpj] });
    storage.removeItem(draftKey(cnpj, client.n1));
  }
  // Permite ao coordenador reagendar uma atividade para um dia útil disponível.
  function reschedule({ id, cnpj, date, expectedDate, note, expectedRevision }, user) {
    if (users[user] !== "C") throw new Error("Só a coordenação pode reagendar manualmente.");
    note = clean(note);
    if (!note) throw new Error(missingRescheduleNote);
    if (note.length > 3000) throw new Error("A anotação deve ter até 3.000 caracteres.");
    if (!validDate(date) || date < day() || !isBusinessDay(date)) {
      throw new Error("Escolha um dia útil a partir de hoje.");
    }
    const field = cnpj ? "prox" : "ag";
    const find = data => cnpj ? data.clients.find(c => c.cnpj === cnpj)
      : data.demands.find(d => d.id === id);
    const previous = find(state);
    if (!previous) throw new Error("Atividade não encontrada.");
    checkRecordRevision(previous, expectedRevision, "A atividade foi atualizada. Reabra o cartão antes de reagendar.");
    if ((!cnpj && previous.st !== statuses[0]) || previous[field] !== expectedDate) {
      throw new DemandRevisionConflict("O agendamento mudou. Abra a atividade atualizada.");
    }
    if (previous[field] === date) throw new Error("Escolha uma data diferente da atual.");
    change(next => {
      const item = find(next);
      item[field] = date;
      const planned = agenda(cnpj ? item.n1 : item.resp, date, next);
      if (!planned.items.includes(item)) throw new Error("O responsável está sem vaga nesta data. Escolha outro dia útil.");
      const entry = logEntry(user, note);
      item.reschedules = [...(item.reschedules || []), { from: expectedDate, to: date, by: user, on: day(), at: entry.at, note }];
      if (!cnpj) item.notas.push(entry);
      item.revision = (item.revision || 0) + 1;
    }, cnpj ? { clients: [cnpj] } : { demands: [id] });
  }
  function agendaDays(user, dates, data = state) {
    const level = users[user];
    const n1 = level === "N1";
    const prospects = n1 ? data.clients.filter(c => c.n1 === user) : [];
    const demands = data.demands.filter(d => d.resp === user);
    const due = item => item.prox || item.ag;
    const finishedOn = date => {
      const completed = data.demands.filter(d => d.completions
        ? d.completions.some(entry => entry.date === date && entry.resp === user)
        : d.resp === user && d.done === date);
      const label = date.split("-").reverse().join("/");
      return completed.concat(prospects.filter(c => c.feita === date || c.hist?.some(note => {
        if (typeof note !== "string") return note.occurrence === date;
        const parts = note.split(" · ", 3);
        return parts[0] === label || note.startsWith(label + ": ") || (parts.length === 3 && parts[1] === label && users[parts[0]] === "N1");
      })));
    };
    const pending = prospects.concat(demands.filter(item => item.st === statuses[0]));
    const first = businessDay(0);
    const requested = new Set(dates);
    // N2 e N3 acumulam as demandas pendentes e recebem os retornos previstos para o dia.
    if (level === "N2" || level === "N3") {
      return new Map([...requested].map(date => {
        const business = date >= first && isBusinessDay(date);
        const returningToday = task => task.ag === date && task.reschedules?.at(-1)?.to === date;
        const items = business ? pending.filter(task => task.ag <= date).sort((a, b) =>
          Number(Boolean(returningToday(b))) - Number(Boolean(returningToday(a))) ||
          priorities.indexOf(a.pri) - priorities.indexOf(b.pri) || a.ag.localeCompare(b.ag) || a.id - b.id) : [];
        return [date, { items, queued: 0, waiting: [], finished: finishedOn(date) }];
      }));
    }
    const last = [...requested].sort().at(-1);
    const result = new Map();
    for (const cursor = new Date(first + "T12:00:00"); pending.length && iso(cursor) <= last; cursor.setDate(cursor.getDate() + 1)) {
      if (!isBusinessDay(cursor)) continue;
      const current = iso(cursor);
      const finished = finishedOn(current);
      const eligible = pending.filter(item => due(item) <= current).sort((a, b) =>
        (n1 ? 0 : priorities.indexOf(a.pri) - priorities.indexOf(b.pri)) || due(a).localeCompare(due(b)));
      const followUps = data.demands.filter(d => !finished.includes(d) &&
        d.reschedules?.some(move => move.kind === "follow-up" && move.on === current && move.resp === user)).length;
      const items = eligible.slice(0, Math.max(0, capacity(user) - finished.length - followUps));
      if (requested.has(current)) result.set(current, { items, queued: eligible.length - items.length, waiting: eligible.slice(items.length), finished });
      for (const item of items) pending.splice(pending.indexOf(item), 1);
      if (pending.length && !eligible.length) {
        const next = pending.reduce((earliest, item) => due(item) < earliest ? due(item) : earliest, last);
        cursor.setTime(new Date(next + "T12:00:00").getTime());
        cursor.setDate(cursor.getDate() - 1);
      }
    }
    for (const date of requested) if (!result.has(date)) result.set(date, { items: [], queued: 0, finished: finishedOn(date) });
    return result;
  }
  const agenda = (user, date, data = state) => agendaDays(user, [date], data).get(date);
  const companyKey = value => value.toUpperCase().replace(/[./-]/g, "");
  // Agrupa as pendências das empresas previstas na agenda. N2 e N3 também consultam demandas de outros níveis.
  function dayTracking(user, date = users[user] === "N1" ? day() : businessDay(0)) {
    const level = users[user];
    if (!levels.includes(level)) return [];
    const scheduled = agenda(user, date).items;
    const companies = level === "N1" ? scheduled.filter(item => item.prox) : scheduled.filter(item => item.id);
    const pending = new Map();
    for (const company of companies) {
      const key = companyKey(company.cnpj);
      if (!pending.has(key)) pending.set(key, { client: company, demands: [] });
    }
    for (const demand of state.demands) {
      if (demand.st === statuses[0] && (level !== "N1" || demand.n1 === user)) {
        pending.get(companyKey(demand.cnpj))?.demands.push(demand);
      }
    }
    return [...pending.values()].map(group => ({
      client: group.client,
      demands: group.demands.sort((a, b) =>
        priorities.indexOf(a.pri) - priorities.indexOf(b.pri) || a.ag.localeCompare(b.ag) || a.id - b.id)
    }));
  }
  return {
    users, priorities, statuses, levels, services: Object.keys(services).map(demandLabel), serviceRule, limit, key, people, day, businessDay, moveBusinessDay, isBusinessDay, nextBusinessDay, visible, canEdit, canWork,
    canProspect, clientDemands, canFollowUp, followUpLabel, hasFollowUpNote,
    statusOf, loadFor, saveDemand, validLink, work, remove, prospect, agenda, dayTracking, companyKey, reschedule, saveDraft,
    replaceState, capacity, addEmployee, applySheet, redistribute, distributionStats, distributionPlan, applyDistribution, undoDistribution,
    all: () => state.demands, staff: () => state.staff,
    clearDraft(cnpj) {
      const client = state.clients.find(c => c.cnpj === cnpj);
      if (client) storage.removeItem(draftKey(cnpj, client.n1));
    },
    demand: id => state.demands.find(d => d.id === id),
    client(cnpj, user) {
      const client = state.clients.find(c => c.cnpj === cnpj);
      if (!canProspect(user, client)) return client;
      return { ...client, rasc: storage.getItem(draftKey(cnpj, client.n1)) ?? client.rasc };
    }
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { createModel, DemandRevisionConflict, checkRecordRevision };
const Model = typeof PilotData === "undefined" ? undefined : createModel(PilotData.state, data => {
  if (typeof persistPilot === "function") persistPilot(data);
  else throw new Error("As alterações devem ser enviadas ao servidor.");
}, typeof localStorage === "undefined" ? undefined : localStorage);
