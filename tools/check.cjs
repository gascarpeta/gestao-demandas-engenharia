// Confere todos os arquivos JavaScript, incluindo novas telas que forem adicionadas.
const { readdirSync } = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = join(__dirname, "..");
const files = ["src", "tests", "tools"].flatMap(folder =>
  readdirSync(join(root, folder), { recursive: true })
    .filter(file => /\.(?:js|cjs)$/.test(file))
    .map(file => join(root, folder, file))
);

for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit", windowsHide: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(`${files.length} arquivos JavaScript verificados.`);
