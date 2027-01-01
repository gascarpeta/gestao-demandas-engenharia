// Migração única da base local legada para um schema PostgreSQL vazio.
const { DatabaseSync } = require("node:sqlite");
const { resolve } = require("node:path");
const { PostgresRepository } = require("../src/database/repository.cjs");

// Importa a base local anterior, preservando seus registros e revisões.
async function main() {
  if (process.argv.length !== 3) throw new Error("Uso: npm run migrate:pilot -- caminho-do-banco-local.sqlite");
  const source = new DatabaseSync(resolve(process.argv[2]), { readOnly: true });
  let row;
  try { row = source.prepare("SELECT revision, data FROM pilot WHERE id=1").get(); }
  finally { source.close(); }
  if (!row) throw new Error("A base de origem está vazia.");
  const state = JSON.parse(row.data);
  if (!Array.isArray(state.demands) || !Array.isArray(state.clients) || !state.staff || !state.catalog ||
      !Number.isSafeInteger(row.revision) || row.revision < 0 || !Number.isSafeInteger(state.nextId)) {
    throw new Error("Formato de origem inválido.");
  }
  const repository = new PostgresRepository({ initialState: () => state, initialRevision: row.revision, requireEmpty: true });
  try {
    const restored = await repository.initialize();
    console.log(JSON.stringify({ revision: restored.revision, demands: restored.state.demands.length,
      companies: restored.state.clients.length, employees: Object.keys(restored.state.staff).length,
      notes: restored.state.demands.reduce((count, demand) => count + demand.notas.length, 0) }));
  } finally { await repository.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
