const { createPilot } = require("../src/backend/server.cjs");
const { PostgresRepository } = require("../src/database/repository.cjs");
const { readFrontendAsset } = require("../src/frontend/assets.cjs");

let pilot;

module.exports = async function portfolio(req, res) {
  const url = new URL(req.url, "http://localhost");
  const paths = url.searchParams.getAll("portfolio_path");
  const path = url.pathname === "/api/portfolio" ? paths.at(-1) || "/" : url.pathname;
  url.searchParams.delete("portfolio_path");

  const reply = (status, message) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: message }));
  };

  if (req.method !== "GET" || path === "/api/action" || path === "/api/maintenance") {
    return reply(403, "Demonstração pública em modo de consulta.");
  }

  try {
    if (!process.env.DATABASE_URL) return reply(503, "Banco da demonstração ainda em configuração.");
    if (!pilot) {
      pilot = createPilot({
        repository: new PostgresRepository({ readOnly: true, poolSize: 1 }),
        collectMetrics: false,
        readAsset: name => {
          const asset = readFrontendAsset(name);
          return name === "index.html" ? asset.replace("Dados fictícios • Piloto local", "Dados fictícios • Consulta pública") : asset;
        }
      }).catch(error => {
        pilot = undefined;
        throw error;
      });
    }
    req.url = path + url.search;
    return await (await pilot)(req, res);
  } catch (error) {
    console.error("Não foi possível carregar a demonstração", error.code || error.name);
    return reply(503, "Banco da demonstração temporariamente indisponível.");
  }
};
