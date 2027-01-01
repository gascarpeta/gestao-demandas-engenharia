// Recebe as ações da interface, consulta o banco e responde aos funcionários.
const { createServer } = require("node:http");
const { gzip } = require("node:zlib");
const { promisify } = require("node:util");
const compress = promisify(gzip);
const { createModel, DemandRevisionConflict } = require("../domain/model.js");
const { parse } = require("csv-parse/sync");
const { seed } = require("./seed.cjs");
const { createProfileAuthenticator } = require("./auth.cjs");
const { PostgresRepository, normalize, summary } = require("../database/repository.cjs");
const { Monitor } = require("../database/monitor.cjs");
const { maintain, MaintenanceError } = require("../database/maintenance.cjs");
const { readFrontendAsset, readBrandAsset } = require("../frontend/assets.cjs");

process.env.TZ = "America/Sao_Paulo";

async function createPilot({ repository = new PostgresRepository(), authenticate, publicOrigin = process.env.PILOT_PUBLIC_ORIGIN,
  readAsset = readFrontendAsset, collectMetrics = true } = {}) {
  if (publicOrigin) {
    const origin = new URL(publicOrigin);
    if (!["http:", "https:"].includes(origin.protocol) || origin.origin !== publicOrigin) {
      throw new Error("PILOT_PUBLIC_ORIGIN deve conter a origem HTTP(S) sem caminho.");
    }
  }
  let cache = await repository.initialize();
  const monitor = new Monitor(repository.pool);
  const monitoringContext = new WeakMap();
  let clientsByCnpj = new Map(cache.state.clients.map(c => [c.cnpj, c]));
  const operationsCache = new Map();
  const compressedOperations = new WeakMap();
  function accept(snapshot) {
    if (cache.revision >= snapshot.revision) return;
    cache = snapshot;
    clientsByCnpj = new Map(cache.state.clients.map(c => [c.cnpj, c]));
    operationsCache.clear();
  }
  const snapshot = () => cache;
  let pendingState;
  class ConflictError extends Error {}
  class ForbiddenError extends Error {}
  const metadata = (principal = null) => {
    const { revision, state } = snapshot();
    return { revision, ...(principal ? { principal } : {}), state: { staff: state.staff, catalog: state.catalog, clients: [], demands: [] } };
  };
  // Envia as informações operacionais necessárias ao perfil, incluindo as empresas da agenda.
  async function operationalSnapshot(principal = null) {
    if (operationsCache.has(principal)) return operationsCache.get(principal);
    let { revision, state } = snapshot();
    let ids;
    if (principal) {
      for (let attempt = 0; attempt < 3; attempt++) {
        ids = await repository.visibleDemandIds(principal, revision);
        if (ids) break;
        accept(await repository.snapshot());
        ({ revision, state } = snapshot());
      }
      if (!ids) throw new ConflictError("Os dados foram atualizados. Tente consultar novamente.");
    }
    const role = principal && state.staff[principal]?.level;
    const unrestricted = !principal || role === "C";
    const clients = unrestricted || role === "N1" ? state.clients : [];
    const allowed = new Set(ids);
    const demands = principal ? state.demands.filter(d => allowed.has(d.id)) : state.demands;
    const result = {
      revision,
      ...(principal ? { principal } : {}),
      state: {
        staff: state.staff, catalog: state.catalog, nextId: state.nextId,
        ...(unrestricted ? { lastDistribution: state.lastDistribution } : {}),
        clients: clients.map(({ hist, rasc, ...c }) => ({
          ...c, hist: hist?.map(entry => {
            if (typeof entry !== "string") return { occurrence: entry.occurrence };
            const date = /^(?:[^·]+ · )?(\d{2}\/\d{2}\/\d{4})(?: · |: )/.exec(entry)?.[1];
            return { occurrence: date?.split("/").reverse().join("-") };
          })
        })),
        demands: demands.map(({ notas, link, ...d }) => ({
          ...d,
          openedAt: notas?.find(note => note?.kind === "opened" && note.at)?.at,
          reassignedAt: notas?.findLast(note => note?.kind === "redistributed" && note.at)?.at,
          archivedAt: d.st === "Arquivada" ? notas?.findLast(note => note?.text === "Demanda arquivada." && note.at)?.at : undefined
        }))
      }
    };
    const payload = Buffer.from(JSON.stringify(result));
    if (revision === cache.revision) operationsCache.set(principal, payload);
    return payload;
  }
  async function portal(searchParams) {
    const query = normalize((searchParams.get("q") || "").trim().slice(0, 200));
    const status = searchParams.get("status");
    const owner = searchParams.get("owner");
    const open = searchParams.get("open") === "1";
    const priority = searchParams.get("priority");
    const late = status === "Atrasada";
    const date = model.day();
    const cnpj = /^[a-z\d./-]+$/.test(query) ? query.replace(/[./-]/g, "") : "";
    const exact = /^#(\d+)$/.exec(query);
    return repository.portal({ status: open || late ? "Em andamento" : status, priority,
      before: late ? date : null, from: !open && status === "Em andamento" ? date : null, owner, query: exact ? "" : query,
      exactId: exact ? Number(exact[1]) : undefined,
      cnpj: cnpj.length >= 8 ? cnpj : "", page: Math.trunc(Number(searchParams.get("page"))) || 0 });
  }
  function distribution(searchParams) {
    const { revision, state } = snapshot();
    const level = searchParams.get("level");
    if (!model.levels.includes(level)) throw new Error("Escolha um nível válido.");
    const query = normalize((searchParams.get("q") || "").trim().slice(0, 200));
    const owner = searchParams.get("owner");
    const service = searchParams.get("service");
    const priority = searchParams.get("priority");
    const exact = /^#(\d+)$/.exec(query);
    const available = state.demands.filter(d => d.nivel === level && d.st === "Em andamento");
    const services = [...new Set(available.map(d => d.serv))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const unassigned = available.filter(d => !d.resp).length;
    const rows = available.filter(d =>
      (!owner || (owner === "__unassigned__" ? !d.resp : d.resp === owner)) && (!service || d.serv === service) && (!priority || d.pri === priority) &&
      (exact ? d.id === Number(exact[1]) : !query || normalize([d.id, d.serv, d.razao, d.cnpj, d.resp].join(" ")).includes(query)));
    if (searchParams.get("mode") === "ids") return { revision, ids: rows.map(d => d.id) };
    const byDate = (a, b) => (a.ag || "").localeCompare(b.ag || "");
    const sorters = {
      date: byDate,
      priority: (a, b) => model.priorities.indexOf(a.pri) - model.priorities.indexOf(b.pri) || byDate(a, b),
      supplier: (a, b) => a.razao.localeCompare(b.razao, "pt-BR") || byDate(a, b)
    };
    const sort = searchParams.get("sort");
    const compare = Object.hasOwn(sorters, sort) ? sorters[sort] : byDate;
    rows.sort((a, b) => compare(a, b) || a.id - b.id);
    const page = Math.max(0, Math.min(Math.ceil(rows.length / 50) - 1, Math.trunc(Number(searchParams.get("page"))) || 0));
    return { revision, total: rows.length, totalLevel: available.length, unassigned, services, page,
      rows: rows.slice(page * 50, (page + 1) * 50).map(summary), ...model.distributionStats(level, state) };
  }
  function distributionHistory(searchParams) {
    const { state } = snapshot();
    if (state.staff[searchParams.get("user")]?.level !== "C") throw new Error("Histórico disponível para a coordenação.");
    const level = searchParams.get("level");
    if (!model.levels.includes(level)) throw new Error("Escolha um nível válido.");
    const rows = state.demands.filter(task => task.nivel === level).flatMap(task =>
      task.notas.filter(note => note?.kind === "redistributed").map(note => ({
        id: task.id, service: task.serv, company: task.razao, at: note.at, author: note.author,
        text: note.text, from: note.from, to: note.to, reason: note.reason, reversed: note.reversed
      })));
    rows.sort((a, b) => (b.at || "").localeCompare(a.at || "") || b.id - a.id);
    const page = Math.max(0, Math.min(Math.ceil(rows.length / 25) - 1, Math.trunc(Number(searchParams.get("page"))) || 0));
    return { total: rows.length, page, rows: rows.slice(page * 25, (page + 1) * 25) };
  }
  // Aplica as mesmas regras de negócio no servidor para validar as operações.
  const model = createModel(snapshot().state, data => { pendingState = data; });


  const columns = ["ID", "Revisão", "Empresa", "CNPJ", "Serviço", "Nível", "Prioridade", "Aberta por",
    "Responsável", "Prazo", "Status", "Última anotação", "Nova anotação"];
  const safeCell = value => {
    const text = String(value ?? "");
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  function kpi(searchParams) {
    const { state, revision } = snapshot();
    if (state.staff[searchParams.get("user")]?.level !== "C") throw new Error("Relatório disponível para a coordenação.");
    const today = model.day();
    const from = searchParams.get("from") || today.slice(0, 7) + "-01";
    const to = searchParams.get("to") || today;
    const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    if (!isDate(from) || !isDate(to) || from > to) throw new Error("Informe um período válido.");
    const service = (searchParams.get("service") || "").trim();
    const company = (searchParams.get("company") || "").trim().slice(0, 160);
    const mode = searchParams.get("mode") || "completed";
    if (!["completed", "pending", "all"].includes(mode)) throw new Error("Selecione a situação do relatório.");
    const companyQuery = normalize(company);
    const cnpjQuery = /^[\d./-]+$/.test(companyQuery) ? companyQuery.replace(/[^\d]/g, "") : "";
    const totals = { completed: 0, pending: 0, late: 0 };
    const groups = new Map();
    const rows = [];
    const services = [...new Set(state.demands.map(d => d.serv))].sort((a, b) => a.localeCompare(b, "pt-BR"));

    for (const demand of state.demands) {
      if (service && demand.serv !== service) continue;
      if (companyQuery && !normalize(demand.razao).includes(companyQuery) &&
        !(cnpjQuery && demand.cnpj.replace(/[^\d]/g, "").includes(cnpjQuery))) continue;
      const completions = demand.completions?.length ? demand.completions :
        demand.done ? [{ date: demand.done, resp: demand.resp }] : [];
      const completion = completions.filter(entry => entry.date >= from && entry.date <= to)
        .sort((a, b) => a.date.localeCompare(b.date)).at(-1);
      const pending = demand.st === "Em andamento";
      const late = pending && model.statusOf(demand, today) === "Atrasada";
      let group = groups.get(demand.serv);
      if (!group) { group = { service: demand.serv, completed: 0, pending: 0, late: 0 }; groups.set(demand.serv, group); }
      if (!completion && !pending) continue;
      for (const [key, matches] of Object.entries({ completed: !!completion, pending, late })) {
        if (matches) { group[key]++; totals[key]++; }
      }
      if ((mode === "completed" && !completion) || (mode === "pending" && !pending)) continue;
      rows.push({ ...summary(demand), status: model.statusOf(demand, today), completionDate: completion?.date || "",
        completionBy: completion?.by || "", completionOwner: completion?.resp || "" });
    }
    rows.sort((a, b) => (b.completionDate || "").localeCompare(a.completionDate || "") ||
      (a.ag || "").localeCompare(b.ag || "") || a.id - b.id);
    const byService = [...groups.values()].sort((a, b) => a.service.localeCompare(b.service, "pt-BR"));
    const page = Math.max(0, Math.min(Math.ceil(rows.length / 50) - 1, Math.trunc(Number(searchParams.get("page"))) || 0));
    return { revision, from, to, today, service, company, mode, totals, byService, services, total: rows.length, page, rows };
  }
  const kpiColumns = ["ID", "Serviço", "Empresa", "CNPJ", "Nível", "Responsável atual", "Prioridade",
    "Prazo", "Status atual", "Conclusão no período", "Concluída por", "Responsável na conclusão"];
  const kpiData = d => [d.id, d.serv, d.razao, d.cnpj, d.nivel, d.resp, d.pri, d.ag, d.status,
    d.completionDate, d.completionBy, d.completionOwner];
  function kpiCsv(report) {
    return "\uFEFF" + [kpiColumns, ...report.rows.map(kpiData)].map(row => row.map(safeCell).join(",")).join("\r\n");
  }
  function kpiPrint(report) {
    const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
    const date = value => value?.split("-").reverse().join("/") || "—";
    const mode = { completed: "Concluídas no período", pending: "Pendências atuais", all: "Concluídas no período e pendências atuais" }[report.mode];
    const displayRow = d => [d.id, d.serv, d.razao, d.cnpj, d.resp, d.status, date(d.ag), date(d.completionDate), d.completionBy || d.completionOwner];
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório de demandas</title>
      <link rel="stylesheet" href="/print.css"></head><body>
      <button class="print-button" id="print-report">Imprimir / Salvar PDF</button><script defer src="/print.js"></script><h1>Relatório de demandas de Engenharia</h1>
      <p>Serviço: ${esc(report.service || "Todos os serviços")} | Empresa: ${esc(report.company || "Todas as empresas")}</p>
      <p>Conclusões de ${date(report.from)} a ${date(report.to)} | Pendências na data de ${date(report.today)}</p>
      <h2>Indicadores</h2><p>${report.totals.completed} concluídas no período | ${report.totals.pending} pendências atuais | ${report.totals.late} atrasadas</p>
      <h2>Por serviço</h2><table><thead><tr><th>Serviço</th><th>Concluídas</th><th>Pendências</th><th>Atrasadas</th></tr></thead><tbody>${report.byService.map(group => `<tr><td>${esc(group.service)}</td><td>${group.completed}</td><td>${group.pending}</td><td>${group.late}</td></tr>`).join("")}</tbody></table>
      <h2>${mode} (${report.total})</h2><table><thead><tr>${["ID","Serviço","Empresa","CNPJ","Responsável atual","Status atual","Prazo","Conclusão no período","Concluída por"].map(value => `<th>${value}</th>`).join("")}</tr></thead>
      <tbody>${report.rows.map(row => `<tr>${displayRow(row).map(value => `<td>${esc(value)}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="9">Nenhuma demanda neste recorte.</td></tr>'}</tbody></table></body></html>`;
  }
  function csv(data) {
    const rows = data.demands.map(d => {
      const note = d.notas.at(-1);
      return [d.id, d.revision || 0, d.razao, d.cnpj, d.serv, d.nivel, d.pri, d.n1, d.resp,
        d.ag, d.st, note?.text ?? note ?? "", ""];
    });
    return "\uFEFF" + [columns, ...rows].map(row => row.map(safeCell).join(",")).join("\r\n");
  }
  // Confere o formato do arquivo antes de encaminhar as alterações da planilha.
  function importSheet(text, actor) {
    if (typeof text !== "string") throw new Error("Envie um arquivo CSV.");
    let rows;
    try {
      const delimiter = text.split(/\r?\n/, 1)[0].includes(";") ? ";" : ",";
      rows = parse(text, { skip_empty_lines: true, bom: true, delimiter, columns(header) {
        if (header.length !== columns.length || header.some((column, index) => column !== columns[index])) {
          throw new Error("Cabeçalhos diferentes do arquivo exportado.");
        }
        return header;
      }});
    } catch (error) {
      throw new Error("CSV inválido. Preserve os cabeçalhos e baixe a aba Demandas. " + error.message);
    }
    const changes = rows.map(row => ({
      id: /^\d+$/.test(row.ID) ? Number(row.ID) : NaN,
      version: /^\d+$/.test(row["Revisão"]) ? Number(row["Revisão"]) : NaN,
      owner: row["Responsável"].trim(),
      date: row.Prazo.trim().replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, (_, d, m, y) =>
        [y, m.padStart(2, "0"), d.padStart(2, "0")].join("-")),
      status: row.Status.trim(),
      note: row["Nova anotação"].trim()
    }));
    return model.applySheet(changes, actor);
  }
  const methods = new Set(["saveDemand", "work", "prospect", "reschedule", "remove", "addEmployee", "redistribute", "distributionPlan", "applyDistribution", "undoDistribution"]);
  const assets = new Map([
    ["/", ["index.html", "text/html"]], ["/index.html", ["index.html", "text/html"]], ["/portal", ["index.html", "text/html"]],
    ...["styles.css", "print.css"].map(name => ["/" + name, [name, "text/css"]]),
    ...["model.js", "view.js", "controller.js", "print.js"].map(name => ["/" + name, [name, "text/javascript"]])
  ]);
  // Envia a resposta ao navegador e aplica as proteções de acesso e conteúdo.
  async function send(res, status, body, mime = "application/json") {
    const context = monitoringContext.get(res);
    if (context && status >= 400 && typeof body?.error === "string") {
      context.reason = status >= 500 ? "Serviço temporariamente indisponível." :
        context.operation === "importSheet" && !context.duplicate ? "Importação recusada. Confira o arquivo e as revisões das linhas." :
          body.error.replace(/[\r\n]+/g, " ").slice(0, 240);
    }
    let payload = mime === "application/json" && !Buffer.isBuffer(body) ? JSON.stringify(body) : body;
    const textual = mime.startsWith("text/") || mime === "application/json" || mime === "image/svg+xml";
    const headers = { "Content-Type": mime + (textual ? "; charset=utf-8" : ""), "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Vary": "Accept-Encoding",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()", "X-Robots-Tag": "noindex, nofollow" };
    if (textual && Buffer.byteLength(payload) > 1024 && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(res.req.headers["accept-encoding"] || "")) {
      if (Buffer.isBuffer(payload)) {
        if (!compressedOperations.has(payload)) compressedOperations.set(payload, compress(payload, { level: 1 }));
        payload = await compressedOperations.get(payload);
      } else payload = await compress(payload, { level: 1 });
      headers["Content-Encoding"] = "gzip";
    }
    headers["Content-Length"] = Buffer.byteLength(payload);
    res.writeHead(status, headers);
    res.end(payload);
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url, "http://" + (req.headers.host || "127.0.0.1"));
      const path = url.pathname;
      if (req.method === "GET" && path === "/healthz") {
        try { await repository.pool.query("SELECT 1"); return send(res, 200, { status: "ok" }); }
        catch { return send(res, 503, { status: "unavailable" }); }
      }
      const knownRoutes = ["/api/state", "/api/meta", "/api/operations", "/api/revision", "/api/portal", "/api/kpi", "/api/distribution", "/api/demand", "/api/client", "/api/sheet.csv", "/api/action", "/api/monitoring", "/api/maintenance"];
      const context = { path: knownRoutes.includes(path) ? path : "/api/unknown", actor: null,
        operation: path === "/api/action" ? "action" : path === "/api/maintenance" ? "maintenance" : null, demandId: null, reason: null };
      if (path.startsWith("/api/") && path !== "/api/monitoring") {
        monitoringContext.set(res, context);
        if (collectMetrics) monitor.track(res, context);
      }
      const principal = authenticate ? await authenticate(req.headers.authorization) : null;
      context.actor = principal;
      if (authenticate && !principal) {
        res.setHeader("WWW-Authenticate", 'Basic realm="Engenharia", charset="UTF-8"');
        return send(res, 401, { error: "Credenciais inválidas." });
      }
      if (req.method === "GET") {
        if (path.startsWith("/brand/")) {
          const asset = readBrandAsset(path);
          return asset ? send(res, 200, asset.data, asset.mime) : send(res, 404, { error: "Arquivo visual não encontrado." });
        }
        if (assets.has(path)) {
          const [name, mime] = assets.get(path);
          return send(res, 200, readAsset(name), mime);
        }
        // Restringe o acompanhamento de falhas e desempenho à coordenação.
        if (path === "/api/monitoring") {
          let databaseAvailable = true;
          try { accept(await repository.snapshot()); } catch { databaseAvailable = false; }
          const actor = principal || url.searchParams.get("user");
          if (cache.state.staff[actor]?.level !== "C") {
            monitoringContext.set(res, context);
            if (collectMetrics) monitor.track(res, context);
            return send(res, 403, { error: "Acesso exclusivo da coordenação." });
          }
          const requestedHours = Number(url.searchParams.get("hours"));
          const hours = [0.25, 24, 168].includes(requestedHours) ? requestedHours : 24;
          const filterActor = url.searchParams.get("actor");
          const kind = url.searchParams.get("kind");
          if (filterActor && !Object.hasOwn(cache.state.staff, filterActor)) return send(res, 400, { error: "Perfil inválido." });
          if (kind && !["operation", "validation", "conflict", "denied", "technical", "slow"].includes(kind)) return send(res, 400, { error: "Tipo inválido." });
          return send(res, 200, await monitor.report({ hours, actor: filterActor || null, kind: kind || null, databaseAvailable,
            page: Math.max(0, Math.min(100000, Math.trunc(Number(url.searchParams.get("page"))) || 0)) }));
        }
        // Consultas simples usam o PostgreSQL diretamente, sem recarga da base operacional.
        if (["/api/revision", "/api/portal", "/api/demand"].includes(path)) {
          if (principal && !await repository.profileLevel(principal)) return send(res, 403, { error: "Perfil indisponível." });
          if (path === "/api/revision") return send(res, 200, { revision: await repository.revision() });
          if (path === "/api/portal") return send(res, 200, await portal(url.searchParams));
          const detail = await repository.demandDetail(Number(url.searchParams.get("id")), principal);
          if (!detail) return send(res, 404, { error: "Registro não encontrado." });
          if (!detail.allowed) return send(res, 403, { error: "Este perfil não pode consultar as anotações e os detalhes desta demanda." });
          return send(res, 200, detail.data);
        }
        if (path.startsWith("/api/") || path === "/pilot-data.js") {
          accept(await repository.snapshot());
          model.replaceState(cache.state);
        }
        if (principal) {
          const role = snapshot().state.staff[principal]?.level;
          if (!role) return send(res, 403, { error: "Perfil indisponível." });
          if (["/api/state", "/api/distribution", "/api/kpi", "/api/sheet.csv"].includes(path) && role !== "C") {
            return send(res, 403, { error: "Acesso exclusivo da coordenação." });
          }
          url.searchParams.set("user", principal);
        }
        if (path === "/api/state") return send(res, 200, snapshot());
        if (path === "/api/meta") return send(res, 200, metadata(principal));
        if (path === "/api/operations") return send(res, 200, await operationalSnapshot(principal));
        if (path === "/api/kpi") {
          const report = kpi(url.searchParams);
          const format = url.searchParams.get("format");
          if (format === "csv") {
            res.setHeader("Content-Disposition", 'attachment; filename="relatorio-demandas.csv"');
            return send(res, 200, kpiCsv(report), "text/csv");
          }
          if (format === "print") return send(res, 200, kpiPrint(report), "text/html");
          report.rows = report.rows.slice(report.page * 50, (report.page + 1) * 50);
          return send(res, 200, report);
        }
        if (path === "/api/distribution") return send(res, 200, url.searchParams.get("mode") === "history"
          ? distributionHistory(url.searchParams) : distribution(url.searchParams));
        if (path === "/api/client") {
          const record = clientsByCnpj.get(url.searchParams.get("cnpj"));
          if (principal && !["C", "N1"].includes(snapshot().state.staff[principal]?.level)) {
            return send(res, 403, { error: "Acesso à prospecção restrito ao N1 e à coordenação." });
          }
          return record ? send(res, 200, record) : send(res, 404, { error: "Registro não encontrado." });
        }
        if (path === "/pilot-data.js") return send(res, 200, "const PilotData = " + JSON.stringify(metadata(principal)) + ";", "text/javascript");
        if (path === "/api/sheet.csv") {
          res.setHeader("Content-Disposition", 'attachment; filename="demandas-piloto.csv"');
          return send(res, 200, csv(snapshot().state), "text/csv");
        }
      }
      // Confere a origem e o tamanho das solicitações que podem alterar dados ou executar manutenção.
      if (req.method === "POST" && ["/api/action", "/api/maintenance"].includes(path)) {
        if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return send(res, 403, { error: "Origem inválida." });
        if (req.headers.origin && req.headers.origin !== (publicOrigin || url.origin)) return send(res, 403, { error: "Origem inválida." });
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Envie JSON." });
        const sizeLimit = path === "/api/maintenance" ? 1024 : 5_000_000;
        const sizeError = path === "/api/maintenance" ? "Solicitação acima do limite permitido." : "Arquivo acima de 5 MB.";
        if (Number(req.headers["content-length"]) > sizeLimit) return send(res, 413, { error: sizeError });
        let raw = "";
        let size = 0;
        req.setEncoding("utf8");
        for await (const chunk of req) {
          size += Buffer.byteLength(chunk);
          if (size > sizeLimit) return send(res, 413, { error: sizeError });
          raw += chunk;
        }
        const input = JSON.parse(raw);
        // Executa a manutenção leve mediante autorização do coordenador.
        if (path === "/api/maintenance") {
          accept(await repository.snapshot());
          const actor = principal || input.user;
          if (cache.state.staff[actor]?.level !== "C" || (principal && input.user && input.user !== principal)) {
            return send(res, 403, { error: "Manutenção disponível apenas para a coordenação." });
          }
          context.actor = actor;
          try { return send(res, 200, await maintain(repository, actor)); }
          catch (error) {
            if (error instanceof MaintenanceError) return send(res, error.status, { error: error.message });
            throw error;
          }
        }
        const { method, args, revision } = input;
        if (!Array.isArray(args) || (!methods.has(method) && method !== "importSheet")) {
          return send(res, 400, { error: "Operação inválida." });
        }
        context.operation = method === "work" && ["note", "finish", "reopen", "follow-up"].includes(args[2]) ? "work:" + args[2] : method;
        const id = ["work", "remove"].includes(method) ? args[0] : method === "saveDemand" ? args[2] : method === "reschedule" ? args[0]?.id : null;
        context.demandId = Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
        if (!principal && typeof args[1] === "string" && Object.hasOwn(cache.state.staff, args[1])) context.actor = args[1];
        const validRevision = value => Number.isSafeInteger(value) && value >= 0;
        const checksWorkRevision = method === "work" && validRevision(args[6]);
        const checksRecordRevision = checksWorkRevision ||
          (method === "saveDemand" && context.demandId !== null && validRevision(args[3])) ||
          (method === "reschedule" && validRevision(args[0]?.expectedRevision)) ||
          (method === "prospect" && validRevision(args[5])) ||
          (method === "remove" && validRevision(args[2]));
        const createsDemand = method === "saveDemand" && (args[2] === 0 || args[2] == null);
        if (checksWorkRevision && args[2] === "note") {
          if (principal && args[1] !== principal) throw new ForbiddenError("A ação deve ser realizada pelo perfil autenticado.");
          const response = await repository.addNote({ id, actor: args[1], note: args[3], expectedRevision: args[6] });
          return send(res, 200, response);
        }
        // Valida e salva a movimentação junto com seu registro no histórico.
        const response = await repository.mutate(base => {
          accept(base);
          if (principal && (!base.state.staff[principal] || args[1] !== principal)) {
            throw new ForbiddenError("A ação deve ser realizada pelo perfil autenticado.");
          }
          // Novas demandas são conferidas contra a base atual, mesmo quando outra abertura acaba de ser feita.
          const canCreateOnNewRevision = createsDemand && Number.isSafeInteger(revision) && revision >= 0 && revision < base.revision;
          if (base.revision !== revision && method !== "importSheet" && !checksRecordRevision && !canCreateOnNewRevision) {
            throw new ConflictError("A base mudou em outra sessão. Confira os dados e tente novamente.");
          }
          pendingState = undefined;
          model.replaceState(base.state);
          const result = method === "importSheet" ? importSheet(...args) : model[method](...args);
          const audit = pendingState ? { occurred_at: new Date().toISOString(), actor: context.actor, operation: context.operation,
            demand_id: context.demandId || (method === "saveDemand" && !args[2] ? pendingState.nextId - 1 : null),
            kind: "operation", status: 200, duration_ms: null, reason: null } : null;
          return { result, state: pendingState, audit };
        }, { allocateDemandId: createsDemand });
        return send(res, 200, response);
      }
      send(res, 404, { error: "Página não encontrada." });
    } catch (error) {
      if (error.name === "DuplicateDemandError") {
        const context = monitoringContext.get(res);
        if (context) { context.demandId = error.demandId; context.duplicate = true; }
        return send(res, 409, { error: error.message, duplicateId: error.demandId });
      }
      if (error instanceof ConflictError || error instanceof DemandRevisionConflict) return send(res, 409, { error: error.message });
      if (error instanceof ForbiddenError) return send(res, 403, { error: error.message });
      if (error.code === "23505" && error.constraint === "demands_one_open_per_service") {
        const context = monitoringContext.get(res);
        if (context) context.duplicate = true;
        return send(res, 409, { error: "Já existe uma demanda deste serviço em aberto para o mesmo provedor." });
      }
      if (["23502", "23503", "23514", "22007", "22008"].includes(error.code)) {
        return send(res, 400, { error: "A alteração viola uma regra de integridade da base. Confira os campos." });
      }
      if (error.code || error.message?.includes("Connection terminated")) {
        console.error("Falha no PostgreSQL", error.code || error.name);
        return send(res, 503, { error: "Não foi possível acessar a base de dados." });
      }
      if (["SyntaxError", "TypeError", "RangeError"].includes(error.name)) {
        return send(res, 400, { error: "Dados inválidos. Confira os campos e tente novamente." });
      }
      send(res, 400, { error: error.message });
    }
  };
  handler.close = async () => { await monitor.close(); await repository.close(); };
  return handler;
}

module.exports = { createPilot };

if (require.main === module) {
  async function start() {
    const authMode = process.env.PILOT_AUTH_MODE || "individual";
    if (!["demo", "individual"].includes(authMode)) throw new Error("PILOT_AUTH_MODE inválido.");
    const authenticate = authMode === "individual" ? createProfileAuthenticator(process.env.PILOT_PROFILE_HASHES) : undefined;
    const initialState = () => {
      const data = seed();
      if (process.env.PILOT_SEED === "demo") return data;
      return { staff: { Coordenador: data.staff.Coordenador }, catalog: data.catalog, clients: [], demands: [], nextId: 1 };
    };
    const repository = new PostgresRepository({ initialState, autoMigrate: authMode === "demo" && process.env.PILOT_AUTO_MIGRATE === "1" });
    const handler = await createPilot({ authenticate, repository });
    const server = createServer(handler);
    const host = process.env.PILOT_HOST || "127.0.0.1";
    server.listen(Number(process.env.PILOT_PORT || 8787), host, () =>
      console.log("Engenharia escutando em " + host + " na porta " + server.address().port + ". Acesso local: http://127.0.0.1:" + server.address().port));
    const stop = () => server.close(() => handler.close().finally(() => process.exit(0)));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
  start().catch(error => {
    console.error("Não foi possível iniciar o sistema:", error.code || error.message);
    process.exitCode = 1;
  });
}
