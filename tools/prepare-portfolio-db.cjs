const { PostgresRepository } = require("../src/database/repository.cjs");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("Configure DATABASE_URL para o banco da demonstração.");
  const repository = new PostgresRepository({ autoMigrate: true, requireEmpty: true });
  try {
    const snapshot = await repository.initialize();
    console.log(`${snapshot.state.demands.length} demandas fictícias carregadas.`);
  } finally {
    await repository.close();
  }
}

main().catch(error => {
  console.error("Falha ao preparar o banco", error.code || error.message);
  process.exitCode = 1;
});
