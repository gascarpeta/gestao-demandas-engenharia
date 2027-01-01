// Simula vários funcionários usando a aplicação ao mesmo tempo.
const { randomUUID } = require("node:crypto");
const { createServer } = require("node:http");
const { Pool } = require("pg");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");
const { seed } = require("../src/backend/seed.cjs");
const { createPilot } = require("../src/backend/server.cjs");
const { PostgresRepository } = require("../src/database/repository.cjs");
const { generateCredentials, createProfileAuthenticator } = require("../src/backend/auth.cjs");

// Cria um conjunto maior de dados fictícios para medir o desempenho.
function fixture() {
  const state = seed();
  const clients = state.clients.slice();
  for (let i = clients.length; i < 1347; i++) {
    state.clients.push({ ...structuredClone(clients[i % clients.length]),
      cnpj: "00.000.000/" + String(i + 1).padStart(4, "0") + "-00", razao: "Empresa fictícia " + (i + 1) });
  }
  for (let i = Object.keys(state.staff).length; i < 15; i++) {
    state.staff["Perfil fictício " + i] = { level: ["N1", "N2", "N3"][i % 3], category: i % 2 ? "Estagiário" : "Efetivo", shift: "Integral" };
  }
  const services = [
    { name: "Demanda 1", level: "N2" },
    { name: "Demanda 2", level: "N1" },
    { name: "Demanda 11", level: "N3" },
    { name: "Demanda 7", level: "N2" },
    { name: "Demanda 12", level: "N3" },
    { name: "Demanda 5", level: "N2" }
  ];
  const workers = Object.fromEntries(["N1", "N2", "N3"].map(level => [level, Object.keys(state.staff).filter(name => state.staff[name].level === level)]));
  const template = state.demands[0];
  state.demands = Array.from({ length: 7303 }, (_, i) => {
    const c = state.clients[i % state.clients.length];
    const service = services[Math.floor(i / state.clients.length)];
    const team = workers[service.level];
    return { ...structuredClone(template), id: i + 1, razao: c.razao, cnpj: c.cnpj, n1: c.n1,
      serv: service.name, nivel: service.level, resp: team[i % team.length],
      pri: { N1: "Baixa", N2: "Média", N3: "Alta" }[service.level], revision: 0,
      notas: [{ ...template.notas[0], author: c.n1, text: "Registro fictício de auditoria. ".repeat(5) }] };
  });
  for (let i = 0; i < 17669 - 7303; i++) {
    const d = state.demands[i % 7303];
    d.notas.push({ author: d.resp, kind: "note", at: new Date().toISOString(), text: "Atualização fictícia para simulação de carga. ".repeat(4) });
  }
  state.nextId = 7304;
  return state;
}

// Resume as respostas e os tempos observados no teste.
function summarize(rows) {
  const sorted = rows.map(row => row.ms).sort((a, b) => a - b);
  return { total: rows.length, ok: rows.filter(row => row.status === 200).length,
    p95ms: Math.round(sorted[Math.ceil(sorted.length * .95) - 1]),
    maxBytes: Math.max(...rows.map(row => row.bytes)) };
}

// Executa consultas e gravações concorrentes contra uma base temporária.
async function run(schema) {
  const state = fixture();
  const cycles = Number(process.env.LOAD_CYCLES || 3);
  const sessions = Number(process.env.LOAD_USERS || 15);
  const mixed = process.env.LOAD_MIXED === "1";
  const authenticated = process.env.LOAD_AUTHENTICATED === "1";
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 100) throw new Error("LOAD_CYCLES deve estar entre 1 e 100.");
  if (!Number.isInteger(sessions) || sessions < 1 || sessions > 100) throw new Error("LOAD_USERS deve estar entre 1 e 100.");
  const payload = JSON.stringify(state);
  const repository = new PostgresRepository({ schema, initialState: () => state, autoMigrate: true });
  const available = Object.keys(state.staff).filter(name => state.staff[name].level !== "C" &&
    state.demands.some(demand => demand.resp === name && demand.st === "Em andamento"));
  if (authenticated && sessions > available.length) throw new Error("Perfis distintos insuficientes para o ensaio autenticado.");
  const work = authenticated ? available.slice(0, sessions).map(name => state.demands.find(d => d.resp === name && d.st === "Em andamento")) :
    state.demands.filter(d => d.st === "Em andamento").slice(0, sessions);
  const credentials = new Map();
  let authenticate;
  if (authenticated) {
    const hashes = {};
    for (const name of new Set(["Coordenador", ...work.map(d => d.resp)])) {
      const secret = await generateCredentials();
      hashes[name] = secret.hash;
      credentials.set(name, "Basic " + Buffer.from(name + ":" + secret.password).toString("base64"));
    }
    authenticate = createProfileAuthenticator(JSON.stringify(hashes));
    for (const header of credentials.values()) await authenticate(header);
  }
  const handler = await createPilot({ repository, publicOrigin: "", authenticate });
  let fullReloads = 0;
  const load = repository.load.bind(repository);
  repository.load = (...args) => { fullReloads++; return load(...args); };
  const server = createServer(handler);
  const metrics = {};
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(name, route, options, actor) {
    const start = performance.now();
    const authorization = credentials.get(actor);
    const response = await fetch(base + route, { ...options, headers: {
      ...options?.headers, ...(authorization ? { Authorization: authorization } : {})
    } });
    const data = await response.arrayBuffer();
    (metrics[name] ??= []).push({ ms: performance.now() - start, status: response.status, bytes: data.byteLength });
  }
  try {
    const routes = [["revision", "/api/revision"], ["portal", "/api/portal?page=1"],
      ["kpi", "/api/kpi?user=Coordenador&mode=all"], ["operations", "/api/operations"], ["distribution", "/api/distribution?level=N2"]];
    const write = d => request("write", "/api/action", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "work", revision: 0, args: [d.id, d.resp, "note", "Anotação concorrente", d.ag, d.ag, 0] }) }, d.resp);
    await Promise.all(work.map(async d => {
      for (let cycle = 0; cycle < cycles; cycle++) {
        for (const [name, route] of routes) await request(name, route, undefined, ["kpi", "distribution"].includes(name) ? "Coordenador" : d.resp);
        await request("detail", "/api/demand?id=" + d.id, undefined, d.resp);
        if (mixed && cycle === 0) await write(d);
      }
    }));
    const started = performance.now();
    if (!mixed) await Promise.all(work.map(write));
    await repository.snapshot();
    const result = { profiles: Object.keys(state.staff).length, sessions, cycles, mixed, authenticated, fullReloads, demands: state.demands.length, clients: state.clients.length,
      notes: state.demands.reduce((total, demand) => total + demand.notas.length, 0), fixtureBytes: Buffer.byteLength(payload),
      writeElapsedMs: mixed ? null : Math.round(performance.now() - started), metrics: Object.fromEntries(Object.entries(metrics).map(([name, rows]) => [name, summarize(rows)])) };
    console.log(JSON.stringify(result, null, 2));
    if (Object.values(result.metrics).some(metric => metric.total !== metric.ok)) process.exitCode = 1;
  } finally {
    await new Promise(resolve => server.close(resolve));
    await handler.close();
  }
}

// Cria um ambiente isolado para o teste e remove seus dados ao final.
async function main() {
  const schema = "load_" + randomUUID().replace(/-/g, "");
  try {
    await run(schema);
  } finally {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await pool.end(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
