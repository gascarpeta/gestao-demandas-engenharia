// Adiciona os comandos de importação e exportação ao menu da planilha.
function onOpen() {
  SpreadsheetApp.getUi().createMenu("Piloto Engenharia")
    .addItem("Importar CSV do painel", "importarCsvPainel")
    .addItem("Baixar aba ativa em CSV", "exportarCsvPainel")
    .addToUi();
}
// Abre a seleção do arquivo exportado pelo sistema.
function importarCsvPainel() {
  const html = HtmlService.createHtmlOutput(
    '<p>Selecione o CSV exportado do painel. Ele será carregado em uma nova aba.</p>' +
    '<input type="file" id="file" accept=".csv"><button id="send">Importar</button><p id="msg" role="status"></p>' +
    '<script>const file=document.getElementById("file"),msg=document.getElementById("msg"),send=document.getElementById("send");' +
    'send.onclick=async()=>{if(!file.files.length)return;send.disabled=true;msg.textContent="Importando…";' +
    'google.script.run.withSuccessHandler(n=>msg.textContent="Aba criada: "+n)' +
    '.withFailureHandler(e=>{msg.textContent=e.message;send.disabled=false}).criarAbaDoCsv(await file.files[0].text())};</script>'
  ).setWidth(430).setHeight(170);
  SpreadsheetApp.getUi().showModalDialog(html, "Importar CSV do painel");
}
// Cria uma aba com os dados do arquivo e protege o conteúdo contra fórmulas inesperadas.
function criarAbaDoCsv(csv) {
  const rows = Utilities.parseCsv(csv.replace(/^\uFEFF/, ""));
  if (!rows[0] || rows[0][0] !== "ID" || rows[0][1] !== "Revisão" || rows[0].at(-1) !== "Nova anotação") {
    throw new Error("Use o CSV exportado na seção Equipe e planilha do piloto.");
  }
  const sheet = SpreadsheetApp.getActiveSpreadsheet().insertSheet("Demandas " + Utilities.getUuid().slice(0, 8));
  const formulaSafeRows = rows.map(row => row.map(value => /^\s*[=+@-]/.test(value) ? "'" + value : value));
  sheet.getRange(1, 1, rows.length, rows[0].length).setNumberFormat("@").setValues(formulaSafeRows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, rows[0].length).setBackground("#e9eceb").setFontWeight("bold");
  sheet.setColumnWidths(1, rows[0].length, 120);
  sheet.setColumnWidth(3, 220);
  sheet.setColumnWidths(12, 2, 310);
  sheet.getRange(1, 1, rows.length, rows[0].length).createFilter();
  return sheet.getName();
}
// Gera um arquivo CSV da aba de demandas para enviar ao sistema.
function exportarCsvPainel() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const rows = sheet.getDataRange().getDisplayValues();
  if (rows[0][0] !== "ID" || rows[0][1] !== "Revisão") {
    SpreadsheetApp.getUi().alert("Abra uma aba de demandas antes de exportar.");
    return;
  }
  const csv = "\uFEFF" + rows.map(row => row.map(value => '"' + value.replace(/"/g, '""') + '"').join(",")).join("\r\n");
  const payload = Utilities.base64Encode(csv, Utilities.Charset.UTF_8);
  const html = HtmlService.createHtmlOutput('<p>Depois de baixar, importe o arquivo em Equipe e planilha no piloto.</p>' +
    '<a download="demandas-editadas.csv" href="data:text/csv;charset=utf-8;base64,' + payload + '">Baixar CSV</a>');
  SpreadsheetApp.getUi().showModalDialog(html, "Exportar alterações");
}
