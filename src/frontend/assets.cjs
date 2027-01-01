// Reúne os arquivos visuais na ordem correta para o navegador carregar cada conjunto de uma vez.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const assets = {
  "index.html": ["index.html"],
  "model.js": ["../domain/model.js"],
  "controller.js": ["controller.js"],
  "print.js": ["print.js"],
  "print.css": ["styles/print.css"],
  "styles.css": [
    "styles/theme.css",
    "styles/base.css",
    "styles/layout.css",
    "styles/dashboard.css",
    "styles/demands.css",
    "styles/reports.css",
    "styles/agenda.css",
    "styles/windows.css",
    "styles/team.css"
  ],
  "view.js": [
    "views/common.js",
    "views/dashboard.js",
    "views/demands.js",
    "views/monitoring.js",
    "views/team.js",
    "views/reports.js",
    "views/agenda.js",
    "views/windows.js"
  ]
};

function readFrontendAsset(name) {
  if (!Object.hasOwn(assets, name)) throw new Error("Arquivo da interface indisponível.");
  return assets[name].map(file => readFileSync(join(__dirname, file), "utf8")).join("\n");
}

// Permite incluir o logotipo e fontes oficiais na pasta da identidade visual.
const brandTypes = { svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2" };

function readBrandAsset(path) {
  const match = /^\/brand\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.(svg|png|webp|jpe?g|ico|woff2?))$/.exec(path);
  if (!match) return null;
  try {
    return { data: readFileSync(join(__dirname, "brand", match[1])), mime: brandTypes[match[2]] };
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return null;
    throw error;
  }
}

module.exports = { readFrontendAsset, readBrandAsset };
