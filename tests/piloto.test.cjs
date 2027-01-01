// Testes do sistema com dados fictícios e bases temporárias no PostgreSQL.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { readFileSync, writeFileSync, unlinkSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { once } = require("node:events");
const { parse } = require("csv-parse/sync");
const { createPilot } = require("../src/backend/server.cjs");
const { generateCredentials, createProfileAuthenticator } = require("../src/backend/auth.cjs");
const { PostgresRepository } = require("../src/database/repository.cjs");
const { seed } = require("../src/backend/seed.cjs");
const { readFrontendAsset } = require("../src/frontend/assets.cjs");
const { Pool } = require("pg");

// Cria um espaço exclusivo para cada teste, protegendo a base de trabalho.
const testSchema = () => "test_" + randomUUID().replace(/-/g, "");
async function cleanSchema(schema) {
  if (!/^test_[a-f0-9]{32}$/.test(schema)) throw new Error("Schema de teste inválido.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
  finally { await pool.end(); }
}

test("aplica autenticação individual, permissões e controles HTTP no servidor", async t => {
  const coordinator = "Coordenador";
  const worker = "N2 · Efetivo 1";
  const workerN3 = "N3 · Efetivo 1";
  const [adminSecret, employeeSecret, employeeN3Secret] = await Promise.all([generateCredentials(), generateCredentials(), generateCredentials()]);
  assert.throws(() => createProfileAuthenticator(JSON.stringify({
    [coordinator]: adminSecret.hash, [worker]: adminSecret.hash
  })), /duplicada/);
  const authenticate = createProfileAuthenticator(JSON.stringify({
    [coordinator]: adminSecret.hash, [worker]: employeeSecret.hash, [workerN3]: employeeN3Secret.hash
  }));
  const schema = testSchema();
  const repository = new PostgresRepository({ schema, autoMigrate: true });
  const handler = await createPilot({ repository, authenticate, publicOrigin: "https://engenharia.example.com" });
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await handler.close();
    await cleanSchema(schema);
  });
  const host = `http://127.0.0.1:${server.address().port}`;
  const credentials = (name, password) => ({ Authorization: "Basic " + Buffer.from(name + ":" + password).toString("base64") });
  const headers = credentials(worker, employeeSecret.password);
  const admin = credentials(coordinator, adminSecret.password);
  const call = (path, options) => fetch(host + path, options);
  assert.equal((await call("/api/meta")).status, 401);
  assert.equal((await call("/api/meta", { headers: credentials(worker, adminSecret.password) })).status, 401);
  const page = await call("/", { headers });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  const meta = await (await call("/api/meta", { headers })).json();
  assert.equal(meta.principal, worker);
  assert.equal(meta.state.demands.length, 0);
  for (const route of ["/api/state", "/api/sheet.csv", "/api/distribution?level=N2", "/api/kpi?user=Coordenador"]) {
    assert.equal((await call(route, { headers })).status, 403);
  }
  assert.equal((await call("/api/monitoring?user=Coordenador", { headers })).status, 403);
  assert.equal((await call("/healthz")).status, 200);
  const operations = await (await call("/api/operations", { headers })).json();
  assert.equal(operations.state.clients.length, 0);
  const full = await (await call("/api/state", { headers: admin })).json();
  const companyKey = cnpj => cnpj.toUpperCase().replace(/[./-]/g, "");
  const related = (name, level) => {
    const companies = new Set(full.state.demands.filter(d => d.resp === name && d.st === "Em andamento").map(d => companyKey(d.cnpj)));
    return full.state.demands.filter(d => d.nivel !== level && d.st === "Em andamento" && companies.has(companyKey(d.cnpj)));
  };
  for (const [name, level, data] of [[worker, "N2", operations], [workerN3, "N3", await (await call("/api/operations", {
    headers: credentials(workerN3, employeeN3Secret.password)
  })).json()]]) {
    const expected = related(name, level);
    assert.ok(expected.length > 0);
    const ids = new Set(expected.map(d => d.id));
    assert.ok(expected.every(d => data.state.demands.some(record => record.id === d.id)));
    assert.ok(data.state.demands.every(d => d.nivel === level || d.resp === name || ids.has(d.id)));
  }
  const n3Headers = credentials(workerN3, employeeN3Secret.password);
  const n3Data = await (await call("/api/operations", { headers: n3Headers })).json();
  const allowedIds = new Set(n3Data.state.demands.map(d => d.id));
  const n3Related = related(workerN3, "N3");
  for (const demand of n3Related) {
    const detail = await call("/api/demand?id=" + demand.id, { headers: n3Headers });
    assert.equal(detail.status, 200, "Demanda relacionada #" + demand.id);
    await detail.json();
  }
  const unrelated = full.state.demands.find(d => !allowedIds.has(d.id));
  assert.ok(unrelated);
  const deniedDetail = await call("/api/demand?id=" + unrelated.id, { headers: n3Headers });
  assert.equal(deniedDetail.status, 403);
  assert.ok(!Object.hasOwn(await deniedDetail.json(), "notas"));
  const current = operations.state.demands.find(d => d.resp === worker && d.st === "Em andamento");
  const untouchedId = current.id === 1 ? 2 : 1;
  const rowVersions = async () => (await repository.pool.query(
    "SELECT id,xmin::text AS version FROM demands WHERE id=ANY($1::integer[]) ORDER BY id", [[current.id, untouchedId]])).rows;
  const beforeVersions = await rowVersions();
  const post = (method, args, options = {}) => call("/api/action", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", ...options },
    body: JSON.stringify({ method, args, revision: meta.revision })
  });
  assert.equal((await post("work", [current.id, coordinator, "finish"])).status, 403);
  assert.equal((await post("work", [current.id, worker, "note", "Teste"], { Origin: "https://example.com" })).status, 403);
  assert.equal((await post("work", [current.id, worker, "note", "Teste"], { "Content-Type": "application/jsonx" })).status, 415);
  assert.equal((await post("work", [current.id, worker, "note", "Registro autenticado"], { Origin: "https://engenharia.example.com" })).status, 200);
  const afterVersions = await rowVersions();
  assert.notEqual(afterVersions.find(row => row.id === current.id).version, beforeVersions.find(row => row.id === current.id).version);
  assert.equal(afterVersions.find(row => row.id === untouchedId).version, beforeVersions.find(row => row.id === untouchedId).version);
  const injectedPortal = await (await call("/api/portal?q=" + encodeURIComponent("%') OR 1=1 --"), { headers })).json();
  assert.equal(injectedPortal.total, 0);
  const record = await (await call("/api/demand?id=" + current.id, { headers })).json();
  assert.equal(record.notas.at(-1).author, worker);
  const formula = '=HYPERLINK("https://example.com","teste")';
  assert.equal((await call("/api/action", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "work", revision: meta.revision + 1,
      args: [current.id, worker, "note", formula, current.ag, current.ag, record.revision] })
  })).status, 200);
  const csvResponse = await call("/api/sheet.csv", { headers: admin });
  const exported = parse(await csvResponse.text(), { columns: true, bom: true });
  assert.equal(exported.find(row => Number(row.ID) === current.id)["Última anotação"], "'" + formula);
  const view = runInNewContext(readFrontendAsset("view.js") + "\nView");
  assert.equal(view.esc('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal((await call("/api/kpi?user=" + encodeURIComponent(worker), { headers: admin })).status, 200);
  const printed = await call("/api/kpi?format=print", { headers: admin });
  const printPage = await printed.text();
  assert.match(printPage, /<script defer src="\/print.js"><\/script>/);
  assert.match(printPage, /href="\/print.css"/);
  assert.equal((await call("/print.js", { headers })).status, 200);
  assert.equal((await call("/print.css", { headers })).status, 200);
  assert.match(await (await call("/styles.css", { headers })).text(), /--signal: #d6b84e/);
  assert.match(await (await call("/view.js", { headers })).text(), /function agenda\(/);
  const brandFile = "test-" + randomUUID() + ".svg";
  const brandPath = join(__dirname, "../src/frontend/brand", brandFile);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
  writeFileSync(brandPath, svg, { flag: "wx" });
  try {
    assert.equal((await call("/brand/" + brandFile)).status, 401);
    const logo = await call("/brand/" + brandFile, { headers });
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get("content-type"), /^image\/svg\+xml/);
    assert.equal(await logo.text(), svg);
    assert.equal((await call("/brand/README.md", { headers })).status, 404);
  } finally { unlinkSync(brandPath); }
  const monitoring = await (await call("/api/monitoring?actor=" + encodeURIComponent(worker), { headers: admin })).json();
  assert.equal(monitoring.health.database, "online");
  assert.ok(monitoring.metrics.requests > 0);
  assert.equal(monitoring.metrics.technicalErrors, 0);
  assert.ok(monitoring.events.some(event => event.kind === "operation" && event.actor === worker && event.operation === "work:note" && event.demand_id === current.id));
  assert.ok(monitoring.events.some(event => event.kind === "denied" && event.actor === worker));
  assert.ok(monitoring.events.some(event => event.kind === "validation" && event.actor === worker));
  assert.ok(monitoring.events.every(event => !JSON.stringify(event).includes(formula)));

  const maintenance = (auth, name, origin = "https://engenharia.example.com") => call("/api/maintenance", {
    method: "POST", headers: { ...auth, "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ user: name })
  });
  assert.equal((await maintenance(headers, coordinator)).status, 403);
  assert.equal((await maintenance(admin, coordinator, "https://example.com")).status, 403);
  const db = await repository.pool.connect();
  try {
    await db.query("SELECT pg_advisory_lock(hashtext($1))", ["engenharia-maintenance:" + schema]);
    assert.equal((await maintenance(admin, coordinator)).status, 409);
    await db.query("SELECT pg_advisory_unlock(hashtext($1))", ["engenharia-maintenance:" + schema]);
    await db.query("ANALYZE demands");
    await db.query("UPDATE demands SET revision=revision WHERE id<=1000");
    await db.query("SELECT pg_stat_force_next_flush()");
  } finally { db.release(); }
  const beforeMaintenance = await (await call("/api/state", { headers: admin })).json();
  const completed = await maintenance(admin, coordinator);
  assert.equal(completed.status, 200);
  const result = await completed.json();
  assert.ok(result.checked.some(row => row.table === "demands" && row.status === "updated"));
  assert.deepEqual(await (await call("/api/state", { headers: admin })).json(), beforeMaintenance);
  assert.equal((await maintenance(admin, coordinator)).status, 429);
  const log = await (await call("/api/monitoring?actor=Coordenador&kind=operation", { headers: admin })).json();
  assert.ok(log.events.some(event => event.operation === "maintenance" && event.actor === coordinator));
  const recent = await (await call("/api/monitoring?hours=0.25", { headers: admin })).json();
  assert.equal(recent.hours, 0.25);
  assert.ok(recent.events.some(event => event.operation === "maintenance"));
});

test("agrupa N2 e N3 pelas empresas da agenda e inclui todas as pendências abertas", () => {
  const state = seed();
  const model = runInNewContext(readFileSync(join(__dirname, "../src/domain/model.js"), "utf8") + "\nModel", { PilotData: { state } });
  const today = model.businessDay(0);
  const future = model.moveBusinessDay(today, 5);
  const n2 = "N2 · Efetivo 1", n3 = "N3 · Efetivo 1", n1 = "N1 · Efetivo 1";
  const companyA = "00.000.000/0010-00", companyB = "00.000.000/0011-00", companyC = "00.000.000/0012-00";
  const demand = (id, cnpj, resp, nivel, ag, st = "Em andamento") => ({ id, cnpj, razao: "Empresa " + cnpj, serv: "Demanda 1", resp, nivel, ag, st, pri: "Média", n1, notas: [] });
  state.demands = [
    demand(1, companyA, n2, "N2", today), demand(2, companyA.replace(/[./-]/g, ""), n2, "N2", today),
    demand(3, companyA, n3, "N3", future), demand(4, companyA, n1, "N1", future),
    demand(5, companyA, n2, "N2", today, "Concluída"), demand(6, companyB, n3, "N3", today),
    demand(7, companyB, "N2 · Efetivo 2", "N2", future), demand(8, companyC, n2, "N2", future),
    demand(9, companyC, n3, "N3", future), demand(10, companyB, n3, "N3", today, "Arquivada")
  ];
  model.replaceState(state);
  const grouped = name => JSON.parse(JSON.stringify(model.dayTracking(name, today).map(group => ({ cnpj: model.companyKey(group.client.cnpj), ids: group.demands.map(d => d.id) }))));
  assert.deepEqual(grouped(n2), [{ cnpj: model.companyKey(companyA), ids: [1, 2, 3, 4] }]);
  assert.deepEqual(grouped(n3), [{ cnpj: model.companyKey(companyB), ids: [6, 7] }]);
  assert.ok(model.dayTracking(n2).some(group => group.demands.some(item => item.id === state.demands[2].id)));
  assert.ok(!model.dayTracking(n2).some(group => group.demands.some(item => item.id === state.demands[5].id)));
});

test("sincroniza instâncias PostgreSQL sem perder uma edição concorrente", async t => {
  const schema = testSchema();
  const instances = [];
  t.after(async () => {
    for (const { server, handler } of instances) {
      await new Promise(resolve => server.close(resolve));
      await handler.close();
    }
    await cleanSchema(schema);
  });
  async function startInstance() {
    const handler = await createPilot({ repository: new PostgresRepository({ schema, autoMigrate: true }) });
    const server = createServer(handler);
    instances.push({ server, handler });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return `http://127.0.0.1:${server.address().port}`;
  }
  const [first, second] = await Promise.all([startInstance(), startInstance()]);
  const read = async (url, path) => (await fetch(url + path)).json();
  const [base, other] = await Promise.all([read(first, "/api/portal"), read(second, "/api/revision")]);
  assert.equal(base.total, 2000);
  assert.equal(base.rows.length, 50);
  assert.equal(other.revision, 0);
  const demand = await read(first, "/api/demand?id=1");
  const submit = (url, note) => fetch(url + "/api/action", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "work", revision: 0, args: [demand.id, demand.resp, "note", note] })
  });
  const submissions = await Promise.all([submit(first, "Anotação A"), submit(second, "Anotação B")]);
  assert.deepEqual(submissions.map(response => response.status).sort(), [200, 409]);
  const text = submissions[0].status === 200 ? "Anotação A" : "Anotação B";
  const third = await startInstance();
  for (const url of [first, second, third]) {
    assert.deepEqual(await read(url, "/api/revision"), { revision: 1 });
    assert.equal((await read(url, "/api/demand?id=1")).notas.at(-1).text, text);
  }
  const independent = await read(second, "/api/demand?id=2");
  const firstTask = await read(first, "/api/demand?id=1");
  const versioned = (url, task) => fetch(url + "/api/action", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "work", revision: 1, args: [
      task.id, task.resp, "note", "Registro independente", task.ag, task.ag, task.revision || 0
    ] })
  });
  const distinct = await Promise.all([versioned(first, firstTask), versioned(second, independent)]);
  assert.deepEqual(distinct.map(response => response.status), [200, 200]);
  assert.equal((await read(third, "/api/revision")).revision, 3);
  assert.equal((await read(third, "/api/demand?id=1")).notas.at(-1).text, "Registro independente");
  assert.equal((await read(third, "/api/demand?id=2")).notas.at(-1).text, "Registro independente");
  assert.equal((await versioned(first, firstTask)).status, 409);

  // Dois funcionários podem tentar abrir o mesmo serviço ao mesmo tempo.
  const fields = { razao: "Provedor fictício QA", cnpj: "99.999.999/0001-99", serv: "Demanda 1",
    ag: "2099-01-05", link: "https://example.invalid/teste", nota: "Abertura de teste" };
  const action = (url, method, args, revision) => fetch(url + "/api/action", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method, args, revision })
  });
  const create = (url, data, actor, revision) => action(url, "saveDemand", [data, actor, 0, 0], revision);
  const openings = await Promise.all([
    create(first, fields, "N1 · Efetivo 1", 3),
    create(second, { ...fields, cnpj: "99999999000199", serv: " Demanda 1 " }, "N1 · Efetivo 2", 3)
  ]);
  assert.deepEqual(openings.map(response => response.status).sort(), [200, 409]);
  const rejected = await openings.find(response => response.status === 409).json();
  assert.match(rejected.error, /Já existe uma demanda deste serviço/);
  const opened = (await read(third, "/api/state")).state.demands.filter(d => d.cnpj === fields.cnpj);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, rejected.duplicateId);
  const rejectedHost = openings[0].status === 409 ? first : second;
  const monitoring = await read(rejectedHost, "/api/monitoring?user=Coordenador");
  assert.ok(monitoring.metrics.rejected > 0);
  assert.ok(monitoring.events.some(event => event.kind === "validation" && event.operation === "saveDemand" &&
    event.demand_id === rejected.duplicateId && event.reason.includes("Já existe")));
  const noteConflicts = await read(first, "/api/monitoring?user=Coordenador&kind=conflict");
  assert.ok(noteConflicts.events.some(event => event.operation === "work:note" && event.demand_id === firstTask.id &&
    event.kind === "conflict" && event.status === 409));

  // Outro serviço pode ser aberto, e o serviço concluído pode voltar a ser solicitado.
  assert.equal((await create(first, { ...fields, serv: "Demanda 11" }, "N1 · Efetivo 1", 4)).status, 200);
  assert.equal((await action(first, "work", [opened[0].id, opened[0].resp, "finish", "Concluída", opened[0].ag,
    opened[0].ag, opened[0].revision || 0], 5)).status, 200);
  assert.equal((await create(second, fields, "N1 · Efetivo 2", 6)).status, 200);
  const after = await read(third, "/api/state");
  const sameProvider = after.state.demands.filter(d => d.cnpj === fields.cnpj);
  const existing = sameProvider.find(d => d.serv === "Demanda 1" && d.st === "Em andamento");
  const closed = sameProvider.find(d => d.serv === "Demanda 1" && d.st === "Concluída");
  const otherService = sameProvider.find(d => d.serv === "Demanda 11");
  assert.equal(sameProvider.length, 3);
  const reopened = await action(first, "work", [closed.id, closed.resp, "reopen", "", closed.ag,
    closed.ag, closed.revision], after.revision);
  assert.equal(reopened.status, 409);
  assert.equal((await reopened.json()).duplicateId, existing.id);
  const edited = await action(first, "saveDemand", [{ ...otherService, serv: "Demanda 1", resp: undefined },
    "Coordenador", otherService.id, otherService.revision || 0], after.revision);
  assert.equal(edited.status, 409);
  const rows = parse(await (await fetch(first + "/api/sheet.csv")).text(), { bom: true });
  rows.find(row => Number(row[0]) === closed.id)[10] = "Em andamento";
  const csv = rows.map(row => row.map(cell => '"' + cell.replace(/"/g, '""') + '"').join(",")).join("\n");
  const imported = await action(first, "importSheet", [csv, "Coordenador"], after.revision);
  assert.equal(imported.status, 409);
  assert.equal((await imported.json()).duplicateId, existing.id);
  assert.equal((await read(third, "/api/revision")).revision, after.revision);

  // As ações de cartões independentes podem partir da mesma revisão global.
  const prospect = after.state.clients[0];
  const nextProspect = after.state.clients[2];
  const archived = after.state.demands.find(d => d.id === 3);
  const finish = after.state.demands.find(d => d.id === 4);
  const manual = { id: existing.id, date: "2099-01-06", expectedDate: existing.ag,
    expectedRevision: existing.revision, note: "Reagendamento independente" };
  const edit = [{ ...otherService, link: "https://example.invalid/atualizado", nota: "" },
    "Coordenador", otherService.id, otherService.revision];
  const prospectArgs = [prospect.cnpj, prospect.n1, "Análise independente", prospect.prox, prospect.prox, prospect.revision];
  const manualProspect = { cnpj: nextProspect.cnpj, date: "2099-01-06", expectedDate: nextProspect.prox,
    expectedRevision: nextProspect.revision, note: "Prospecção reagendada" };
  const notes = after.state.demands.filter(d => [6, 7, 8].includes(d.id));
  const currentRevision = after.revision;
  const outcomes = await Promise.all([
    action(first, "reschedule", [manual, "Coordenador"], currentRevision),
    action(second, "saveDemand", edit, currentRevision),
    action(third, "work", [finish.id, finish.resp, "finish", "", finish.ag, finish.ag, finish.revision], currentRevision),
    action(first, "remove", [archived.id, "Coordenador", archived.revision], currentRevision),
    action(second, "prospect", prospectArgs, currentRevision),
    action(third, "reschedule", [manualProspect, "Coordenador"], currentRevision),
    ...notes.map(task => action(first, "work", [task.id, task.resp, "note", "Nota concorrente",
      task.ag, task.ag, task.revision], currentRevision))
  ]);
  for (const response of outcomes) assert.equal(response.status, 200, await response.text());
  const updated = await read(third, "/api/state");
  assert.equal(updated.revision, currentRevision + outcomes.length);
  assert.equal(updated.state.demands.find(d => d.id === existing.id).ag, manual.date);
  assert.equal(updated.state.demands.find(d => d.id === otherService.id).link, edit[0].link);
  assert.equal(updated.state.demands.find(d => d.id === finish.id).st, "Concluída");
  assert.equal(updated.state.demands.find(d => d.id === archived.id).st, "Arquivada");
  assert.equal(updated.state.clients.find(c => c.cnpj === prospect.cnpj).revision, prospect.revision + 1);
  assert.equal(updated.state.clients.find(c => c.cnpj === nextProspect.cnpj).prox, manualProspect.date);
  assert.equal(updated.state.clients.find(c => c.cnpj === nextProspect.cnpj).revision, nextProspect.revision + 1);
  for (const [method, args] of [["reschedule", [manual, "Coordenador"]], ["saveDemand", edit],
    ["prospect", prospectArgs], ["remove", [archived.id, "Coordenador", archived.revision]],
    ["reschedule", [manualProspect, "Coordenador"]],
    ["work", [finish.id, finish.resp, "finish", "", finish.ag, finish.ag, finish.revision]]]) {
    const stale = await action(first, method, args, updated.revision);
    assert.equal(stale.status, 409, await stale.text());
  }
  const conflicts = await read(first, "/api/monitoring?user=Coordenador&kind=conflict");
  for (const operation of ["reschedule", "saveDemand", "prospect", "remove", "work:finish"]) {
    assert.ok(conflicts.events.some(event => event.operation === operation && event.kind === "conflict" && event.status === 409),
      "Conflito ausente no monitor: " + operation);
  }
  assert.equal((await action(first, "addEmployee", [{ name: "Perfil desatualizado", level: "N1",
    category: "Efetivo", shift: "Integral" }, "Coordenador"], currentRevision)).status, 409);
  const scheduled = updated.state.demands.find(d => d.id === existing.id);
  assert.equal((await action(second, "work", [scheduled.id, scheduled.resp, "note", "Nova informação no cartão",
    scheduled.ag, scheduled.ag, scheduled.revision], updated.revision)).status, 200);
  const staleSchedule = { ...manual, expectedDate: scheduled.ag, expectedRevision: scheduled.revision, date: "2099-01-07" };
  assert.equal((await action(third, "reschedule", [staleSchedule, "Coordenador"], updated.revision + 1)).status, 409);
  assert.equal((await read(third, "/api/demand?id=" + scheduled.id)).ag, scheduled.ag);
  const latest = await read(third, "/api/demand?id=" + scheduled.id);
  assert.equal((await action(third, "work", [latest.id, latest.resp, "note", "", latest.ag,
    latest.ag, latest.revision], updated.revision + 1)).status, 400);
  const validations = await read(third, "/api/monitoring?user=Coordenador&kind=validation");
  assert.ok(validations.events.some(event => event.operation === "work:note" && event.demand_id === latest.id &&
    event.kind === "validation" && event.status === 400));
});

test("persiste a campanha, perfis e edições de planilha com controle de revisão", async () => {
  const schema = testSchema();
  let child;
  async function start() {
    child = spawn(process.execPath, [join(__dirname, "../src/backend/server.cjs")], {
      env: { ...process.env, PILOT_PORT: "0", PGSCHEMA: schema, PILOT_AUTH_MODE: "demo", PILOT_SEED: "demo", PILOT_AUTO_MIGRATE: "1" },
      windowsHide: true
    });
    const [chunk] = await once(child.stdout, "data");
    return String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  }
  async function stop() {
    const done = once(child, "exit");
    child.kill();
    await done;
    child = undefined;
  }
  try {
    let host = await start();
    const snapshot = async () => (await fetch(host + "/api/state")).json();
    const submit = (method, args, revision) => fetch(host + "/api/action", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, args, revision })
    });
    const initial = await snapshot();
    assert.equal(initial.state.clients.length, 1106);
    assert.equal(initial.state.demands.length, 2000);
    assert.equal(initial.state.demands.filter(d => d.serv === "Demanda 1" && d.st === "Em andamento" && d.nivel === "N2").length, 1106);
    assert.equal(new Set(initial.state.demands.map(d => d.id)).size, 2000);
    assert.ok(initial.state.clients.every(c => c.hist[0]?.kind === "prospect"));
    const meta = await (await fetch(host + "/pilot-data.js")).text();
    assert.ok(Buffer.byteLength(meta) < 10000);
    const firstPage = await (await fetch(host + "/api/portal")).json();
    const secondPage = await (await fetch(host + "/api/portal?page=1")).json();
    assert.equal(firstPage.total, 2000);
    assert.equal(firstPage.rows.length, 50);
    assert.equal(firstPage.rows.at(-1).id, 1951);
    assert.equal(secondPage.rows[0].id, 1950);
    assert.ok(!("notas" in firstPage.rows[0]));
    const found = await (await fetch(host + "/api/portal?q=00000000000100")).json();
    assert.ok(found.rows.some(d => d.id === 1));
    const details = await (await fetch(host + "/api/demand?id=1")).json();
    assert.match(details.notas[0].text, /Demanda 1 aberta/);
    const completedExample = initial.state.demands.find(d => d.done);
    const reportParams = new URLSearchParams({ user: "Coordenador", from: completedExample.done, to: completedExample.done });
    const reportUrl = host + "/api/kpi?";
    const allReport = await (await fetch(reportUrl + reportParams)).json();
    const completedOnDate = initial.state.demands.filter(d => d.done === completedExample.done);
    assert.equal(allReport.totals.completed, completedOnDate.length);
    assert.equal(allReport.totals.pending, initial.state.demands.filter(d => d.st === "Em andamento").length);
    assert.equal(allReport.rows.length, Math.min(50, completedOnDate.length));
    assert.equal(allReport.byService.reduce((sum, group) => sum + group.completed, 0), completedOnDate.length);
    reportParams.set("service", completedExample.serv);
    const serviceReport = await (await fetch(reportUrl + reportParams)).json();
    assert.equal(serviceReport.totals.completed, completedOnDate.filter(d => d.serv === completedExample.serv).length);
    assert.ok(serviceReport.rows.every(d => d.serv === completedExample.serv));
    reportParams.set("company", completedExample.cnpj.replace(/[^\d]/g, ""));
    const companyReport = await (await fetch(reportUrl + reportParams)).json();
    assert.ok(companyReport.rows.some(d => d.id === completedExample.id));
    assert.ok(companyReport.rows.every(d => d.cnpj === completedExample.cnpj));
    reportParams.delete("company");
    reportParams.set("format", "csv");
    const reportCsv = await fetch(reportUrl + reportParams);
    assert.match(reportCsv.headers.get("content-disposition"), /relatorio-demandas.csv/);
    assert.equal(parse(await reportCsv.text(), { bom: true }).length, serviceReport.total + 1);
    reportParams.set("format", "print");
    assert.match(await (await fetch(reportUrl + reportParams)).text(), /Relatório de demandas de Engenharia/);
    reportParams.delete("format");
    reportParams.set("mode", "pending");
    const pendingReport = await (await fetch(reportUrl + reportParams)).json();
    assert.equal(pendingReport.total, serviceReport.totals.pending);
    assert.ok(pendingReport.rows.every(d => d.st === "Em andamento"));
    reportParams.set("user", completedExample.resp);
    assert.equal((await fetch(reportUrl + reportParams)).status, 400);
    reportParams.set("user", "Coordenador");
    reportParams.set("from", "2099-01-01");
    assert.equal((await fetch(reportUrl + reportParams)).status, 400);
    const employee = { name: "Perfil fictício adicional", level: "N2", category: "Estagiário", shift: "Manhã" };
    assert.equal((await submit("addEmployee", [employee, "Coordenador"], initial.revision)).status, 200);
    const rows = parse(await (await fetch(host + "/api/sheet.csv")).text(), { bom: true });
    assert.equal(rows.length, 2001);
    const encodeSheet = data => data.map(row => row.map(cell => '"' + cell.replace(/"/g, '""') + '"').join(",")).join("\n");
    const changedDate = structuredClone(rows);
    changedDate[1][9] = "2099-04-03";
    const sheetWithoutNote = await submit("importSheet", [encodeSheet(changedDate), "Coordenador"], initial.revision);
    assert.equal(sheetWithoutNote.status, 400);
    assert.match((await sheetWithoutNote.json()).error, /precisa de uma nova anotação/);
    rows[1][8] = employee.name;
    rows[1][10] = "Concluída";
    rows[1][12] = "Importação · teste, com acentuação.";
    const update = encodeSheet(rows);
    const imported = await submit("importSheet", [update, "Coordenador"], initial.revision);
    assert.equal(imported.status, 200);
    assert.equal((await imported.json()).result, 1);
    const todayReport = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
    const campaignReport = await (await fetch(reportUrl + new URLSearchParams({
      user: "Coordenador", from: todayReport, to: todayReport, service: "Demanda 1", mode: "all"
    }))).json();
    assert.equal(campaignReport.totals.completed, 1);
    assert.equal(campaignReport.totals.pending, 1105);
    assert.equal(campaignReport.total, 1106);
    assert.equal(campaignReport.rows[0].id, 1);
    assert.equal(campaignReport.rows[0].completionBy, "Coordenador");
    const updatedPortal = await (await fetch(host + "/api/portal?q=%231&status=Conclu%C3%ADda")).json();
    assert.equal(updatedPortal.rows[0].resp, employee.name);
    assert.equal((await submit("importSheet", [update, "Coordenador"], initial.revision)).status, 409);
    const current = await snapshot();
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
    const n1Demand = current.state.demands.find(d => d.nivel === "N1" && d.st === "Em andamento" && d.ag < today);
    const portalStatus = async (status, query = "#" + n1Demand.id) => {
      const params = new URLSearchParams({ q: query, status });
      return (await (await fetch(host + "/api/portal?" + params)).json()).rows.some(row => row.id === n1Demand.id);
    };
    assert.equal(await portalStatus("Atrasada"), true);
    assert.equal(await portalStatus("Em andamento"), false);
    const missingNote = await submit("work", [n1Demand.id, n1Demand.resp, "follow-up", " \n ", n1Demand.ag, "2099-01-30"], current.revision);
    assert.equal(missingNote.status, 400);
    assert.match((await missingNote.json()).error, /nova anotação/);
    assert.equal((await snapshot()).revision, current.revision);
    assert.equal((await submit("work", [n1Demand.id, n1Demand.resp, "note", "Tentativa registrada no log"], current.revision)).status, 200);
    assert.equal((await (await fetch(host + "/api/demand?id=" + n1Demand.id)).json()).ag, n1Demand.ag);
    assert.equal(await portalStatus("Atrasada", n1Demand.cnpj), true);
    const beforeReschedule = await snapshot();
    const followUp = await submit("work",
      [n1Demand.id, n1Demand.resp, "follow-up", "Sem retorno", n1Demand.ag, "2099-01-30"], (await snapshot()).revision);
    assert.equal(followUp.status, 200);
    assert.equal((await followUp.json()).result, "2099-03-02");
    const rescheduled = await (await fetch(host + "/api/demand?id=" + n1Demand.id)).json();
    assert.equal(rescheduled.st, "Em andamento");
    assert.equal(rescheduled.resp, n1Demand.resp);
    assert.equal(rescheduled.notas.at(-1).text, "Sem retorno");
    assert.equal(rescheduled.reschedules.at(-1).on, "2099-01-30");
    assert.equal(await portalStatus("Atrasada"), false);
    assert.equal(await portalStatus("Em andamento", n1Demand.cnpj), true);
    const afterFirst = await snapshot();
    const other = afterFirst.state.demands.find(d => d.id !== n1Demand.id && d.st === "Em andamento");
    assert.equal((await submit("work", [other.id, other.resp, "note", "Atualização de outro funcionário"], afterFirst.revision)).status, 200);
    const args = [n1Demand.id, n1Demand.resp, "follow-up", "Segundo contato sem retorno",
      rescheduled.ag, rescheduled.ag, rescheduled.revision];
    const second = await submit("work", args, afterFirst.revision);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).result, "2099-04-02");
    assert.equal((await submit("work", args, afterFirst.revision)).status, 409);
    const recurring = await (await fetch(host + "/api/demand?id=" + n1Demand.id)).json();
    assert.equal(recurring.st, "Em andamento");
    assert.equal(recurring.reschedules.length, 2);
    assert.equal(recurring.notas.at(-1).text, "Segundo contato sem retorno");
    const beforeManual = (await snapshot()).revision;
    const schedule = { id: recurring.id, date: "2099-04-03", expectedDate: recurring.ag };
    assert.equal((await submit("reschedule", [schedule, "Coordenador"], beforeManual)).status, 400);
    const edited = { ...recurring, ag: schedule.date };
    assert.equal((await submit("saveDemand", [edited, "Coordenador", recurring.id, recurring.revision], beforeManual)).status, 400);
    assert.equal((await snapshot()).revision, beforeManual);
    schedule.note = "Empresa solicitou outra data";
    const coordinated = await submit("reschedule", [schedule, "Coordenador"], beforeManual);
    assert.equal(coordinated.status, 200);
    const coordinatedDemand = await (await fetch(host + "/api/demand?id=" + recurring.id)).json();
    assert.equal(coordinatedDemand.ag, schedule.date);
    assert.equal(coordinatedDemand.notas.at(-1).text, schedule.note);
    assert.equal(coordinatedDemand.reschedules.at(-1).note, schedule.note);

    const beforeTransfer = await snapshot();
    const firstCampaignDemand = beforeTransfer.state.demands.find(d => d.nivel === "N2" && d.st === "Em andamento");
    const origin = firstCampaignDemand.resp;
    const peer = Object.keys(beforeTransfer.state.staff).find(name => name !== origin && beforeTransfer.state.staff[name].level === "N2");
    const otherLevel = Object.keys(beforeTransfer.state.staff).find(name => beforeTransfer.state.staff[name].level === "N3");
    const transfer = { origin, destinations: [peer], ids: [firstCampaignDemand.id], all: false, reason: "Cobertura de atendimento" };
    const queue = "/api/portal?" + new URLSearchParams({ owner: origin, open: 1 });
    const beforeQueue = await (await fetch(host + queue)).json();
    assert.ok(beforeQueue.rows.every(d => d.resp === origin && d.st === "Em andamento"));
    assert.equal((await submit("redistribute", [transfer, origin], beforeTransfer.revision)).status, 400);
    assert.equal((await submit("redistribute", [{ ...transfer, destinations: [otherLevel] }, "Coordenador"], beforeTransfer.revision)).status, 400);
    assert.equal((await submit("redistribute", [{ ...transfer, ids: [firstCampaignDemand.id, 1] }, "Coordenador"], beforeTransfer.revision)).status, 400);
    assert.equal((await snapshot()).revision, beforeTransfer.revision);
    const moved = await submit("redistribute", [transfer, "Coordenador"], beforeTransfer.revision);
    assert.equal(moved.status, 200);
    const movedResult = await moved.json();
    assert.equal(movedResult.result.total, 1);
    const movedTask = await (await fetch(host + "/api/demand?id=" + firstCampaignDemand.id)).json();
    assert.equal(movedTask.resp, peer);
    assert.equal(movedTask.ag, firstCampaignDemand.ag);
    assert.equal(movedTask.notas.at(-1).author, "Coordenador");
    assert.match(movedTask.notas.at(-1).text, /Cobertura de atendimento/);
    const overviewData = (await (await fetch(host + "/api/operations")).json()).state.demands.find(d => d.id === firstCampaignDemand.id);
    assert.equal(overviewData.openedAt, movedTask.notas[0].at);
    assert.equal(overviewData.reassignedAt, movedTask.notas.at(-1).at);
    assert.ok(!("notas" in overviewData));
    assert.equal((await (await fetch(host + queue)).json()).total, beforeQueue.total - 1);
    const kept = beforeQueue.rows.find(d => d.id !== firstCampaignDemand.id);
    const withExceptions = { ...transfer, all: true, ids: [], excludedIds: [kept.id] };
    const staleException = { ...withExceptions, excludedIds: [firstCampaignDemand.id] };
    assert.equal((await submit("redistribute", [staleException, "Coordenador"], movedResult.revision)).status, 400);
    const remaining = await submit("redistribute", [withExceptions, "Coordenador"], movedResult.revision);
    assert.equal(remaining.status, 200);
    const partialResult = await remaining.json();
    assert.equal(partialResult.result.total, beforeQueue.total - 2);
    assert.deepEqual((await (await fetch(host + queue)).json()).rows.map(d => d.id), [kept.id]);
    assert.equal((await submit("redistribute", [{ ...transfer, all: true }, "Coordenador"], partialResult.revision)).status, 200);
    assert.equal((await (await fetch(host + queue)).json()).total, 0);

    const distribution = await (await fetch(host + "/api/distribution?level=N2&sort=priority")).json();
    assert.ok(distribution.rows.every(row => row.nivel === "N2" && row.st === "Em andamento"));
    assert.ok(distribution.team.every(person => person.level === "N2"));
    assert.equal(distribution.totalLevel, distribution.total);
    const campaignDistribution = await (await fetch(host + "/api/distribution?level=N2&service=Demanda 1")).json();
    assert.ok(campaignDistribution.rows.every(row => row.serv === "Demanda 1"));
    assert.equal((await (await fetch(host + "/api/distribution?level=N2&owner=__unassigned__")).json()).total, 0);
    const task = distribution.rows[0];
    const assignment = { id: task.id, to: distribution.team.find(person => person.name !== task.resp).name };
    const plan = { level: "N2", ids: [task.id], assignments: [assignment] };
    assert.equal((await submit("distributionPlan", [{ ...plan, assignments: [{ ...assignment, to: otherLevel }] }, "Coordenador"], distribution.revision)).status, 400);
    assert.equal((await submit("distributionPlan", [{ ...plan, ids: [task.id, task.id] }, "Coordenador"], distribution.revision)).status, 400);
    const preview = await submit("distributionPlan", [plan, "Coordenador"], distribution.revision);
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).result.moves[0].to, assignment.to);
    assert.equal((await snapshot()).revision, distribution.revision);
    const confirmed = await submit("applyDistribution", [plan, "Coordenador"], distribution.revision);
    assert.equal(confirmed.status, 200);
    const transferHistory = await (await fetch(host + "/api/distribution?level=N2&mode=history&user=Coordenador")).json();
    assert.ok(transferHistory.rows.some(row => row.id === task.id && row.to === assignment.to));
    assert.ok(transferHistory.rows.some(row => row.id === task.id && row.to === assignment.to && !row.text.includes("Motivo:")));
    assert.equal((await submit("applyDistribution", [{ ...plan, reason: "Prévia desatualizada" }, "Coordenador"], distribution.revision)).status, 409);
    const following = await snapshot();
    assert.equal(following.state.demands.find(d => d.id === task.id).resp, assignment.to);
    const undo = await submit("undoDistribution", ["N2", "Coordenador"], following.revision);
    assert.equal(undo.status, 200);
    assert.equal((await snapshot()).state.demands.find(d => d.id === task.id).resp, task.resp);

    const modelCode = readFileSync(join(__dirname, "../src/domain/model.js"), "utf8") + "\nModel";
    const planningBase = await snapshot();
    const planningModel = runInNewContext(modelCode, { PilotData: planningBase });
    assert.equal(planningModel.moveBusinessDay("2026-12-23", 5), "2026-12-31");
    assert.equal(planningModel.moveBusinessDay("2026-12-23", 8), "2027-01-06");
    assert.equal(planningModel.isBusinessDay("2027-03-26"), false);
    for (const level of ["N1", "N2", "N3"]) {
      const ids = planningBase.state.demands.filter(d => d.nivel === level && d.st === "Em andamento").map(d => d.id);
      const balanced = planningModel.distributionPlan({ level, ids, automatic: true }, "Coordenador");
      const capacityTotal = balanced.loads.reduce((sum, employee) => sum + employee.capacity, 0);
      const demandTotal = balanced.loads.reduce((sum, employee) => sum + employee.after, 0);
      assert.equal(demandTotal, ids.length);
      for (const employee of balanced.loads) {
        const target = demandTotal * employee.capacity / capacityTotal;
        assert.ok(Math.abs(employee.after - target) <= 1.1, `${level}: distribuição proporcional`);
      }
    }
    const pendingBase = structuredClone(planningBase);
    const pendingTask = pendingBase.state.demands.find(d => d.nivel === "N2" && d.st === "Em andamento");
    pendingTask.resp = "";
    pendingTask.ag = "";
    const pendingModel = runInNewContext(modelCode, { PilotData: pendingBase, structuredClone, persistPilot() {} });
    assert.equal(pendingModel.statusOf(pendingTask), "Em andamento");
    const assigned = pendingModel.distributionPlan({ level: "N2", ids: [pendingTask.id], automatic: true }, "Coordenador");
    assert.equal(assigned.moves.length, 1);
    assert.equal(assigned.moves[0].ag, pendingModel.businessDay(0));
    pendingModel.applyDistribution({ level: "N2", assignments: assigned.moves.map(move => ({ id: move.id, to: move.to })),
      reason: "Distribuir pendência sem responsável" }, "Coordenador");
    assert.equal(pendingModel.demand(pendingTask.id).ag, assigned.moves[0].ag);
    assert.equal(pendingModel.demand(pendingTask.id).resp, assigned.moves[0].to);
    pendingModel.undoDistribution("N2", "Coordenador");
    assert.equal(pendingModel.demand(pendingTask.id).resp, "");
    assert.equal(pendingModel.demand(pendingTask.id).ag, "");
    for (const level of ["N2", "N3"]) {
      const base = await snapshot();
      const model = runInNewContext(modelCode, { PilotData: base });
      const today = model.businessDay(0);
      const owner = model.people(level).find(name => model.agenda(name, today).items.length > model.capacity(name));
      assert.ok(owner, `A base precisa ter carga acima da capacidade em ${level}`);
      const initialAgenda = model.agenda(owner, today);
      assert.equal(initialAgenda.queued, 0);
      const [returning, retained] = initialAgenda.items;
      const colleague = model.people(level).find(name => name !== owner);
      const saved = await submit("work", [returning.id, owner, "note", "Aguardando retorno"], base.revision);
      assert.equal(saved.status, 200);
      const { revision } = await saved.json();
      const recordUrl = host + "/api/demand?id=" + returning.id;
      const logged = await (await fetch(recordUrl)).json();
      const follow = actor => [returning.id, actor, "follow-up", "", returning.ag, today, logged.revision];
      assert.equal((await submit("work", follow(colleague), revision)).status, 400);
      const followUp = await submit("work", follow(owner), revision);
      assert.equal(followUp.status, 200);
      const { result: returnDate, revision: nextRevision } = await followUp.json();
      const moved = await (await fetch(recordUrl)).json();
      assert.deepEqual(moved.notas, logged.notas);
      assert.equal((await submit("work",
        [returning.id, owner, "follow-up", "", returnDate, returnDate, moved.revision], nextRevision)).status, 400);
      const expected = model.moveBusinessDay(today, level === "N2" ? 8 : 5);
      assert.equal(returnDate, expected);
      model.replaceState((await snapshot()).state);
      assert.ok(!model.agenda(owner, model.moveBusinessDay(returnDate, -1)).items.some(d => d.id === returning.id));
      const returnAgenda = model.agenda(owner, returnDate);
      assert.equal(returnAgenda.queued, 0);
      assert.equal(returnAgenda.items[0].id, returning.id);
      assert.ok(returnAgenda.items.some(d => d.id === retained.id));
      assert.ok(model.agenda(owner, model.moveBusinessDay(returnDate, 1)).items.some(d => d.id === returning.id));
    }
    await stop();
    host = await start();
    const restored = await snapshot();
    assert.equal(restored.state.staff[employee.name].category, "Estagiário");
    assert.equal(restored.state.demands[0].st, "Concluída");
    assert.equal(restored.state.demands[0].resp, employee.name);
    assert.equal(restored.state.demands[0].notas.at(-1).text, rows[1][12]);
  } finally {
    if (child) await stop();
    await cleanSchema(schema);
  }
});
