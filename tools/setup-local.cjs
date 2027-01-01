// Cria uma configuração local de demonstração com credenciais próprias para o banco.
const { randomBytes } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const password = () => randomBytes(24).toString("hex");
const config = [
  `POSTGRES_PASSWORD=${password()}`,
  `APP_DB_PASSWORD=${password()}`,
  "PILOT_AUTH_MODE=demo",
  "PILOT_SEED=demo",
  "PILOT_BIND_IP=127.0.0.1",
  "PILOT_PUBLIC_PORT=8789",
  "PG_PUBLIC_PORT=55432"
].join("\n") + "\n";

try {
  writeFileSync(join(__dirname, "..", ".env"), config, { flag: "wx", mode: 0o600 });
  console.log("Ambiente local de homologação configurado.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Configuração local existente preservada.");
}
