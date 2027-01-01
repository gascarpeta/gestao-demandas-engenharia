# Guia de alteração do frontend

A identidade visual atual foi mantida. A equipe de TI pode aplicar a identidade oficial da empresa seguindo os arquivos abaixo.

## Onde alterar

| Arquivo | O que controla |
| --- | --- |
| `src/frontend/styles/theme.css` | Paleta, fonte, cor principal, bordas, sombras e dimensões gerais. Comece por aqui. |
| `src/frontend/styles/layout.css` | Menu lateral, cabeçalho, formato da página e adaptação para celular. |
| `src/frontend/styles/base.css` | Botões, campos, tabelas, painéis, mensagens e textos comuns. |
| `src/frontend/index.html` | Nome da aplicação, marca, logotipo, cor do navegador (`theme-color`) e estrutura principal. |
| `src/frontend/brand/` | Imagens e fontes oficiais da empresa. |
| `src/frontend/styles/print.css` | Aparência do relatório para impressão e PDF. |

## Telas por módulo

| Tela | Conteúdo visual | Estilos |
| --- | --- | --- |
| Visão geral | `views/dashboard.js` | `styles/dashboard.css` |
| Demandas e portal | `views/demands.js` | `styles/demands.css` |
| Agenda | `views/agenda.js` | `styles/agenda.css` |
| Indicadores e relatórios | `views/reports.js` | `styles/reports.css` |
| Monitoramento | `views/monitoring.js` | `styles/reports.css` |
| Equipe e distribuição | `views/team.js` | `styles/team.css` |
| Janelas e formulários | `views/windows.js` | `styles/windows.css` |

Os caminhos começam em `src/frontend/`. Os elementos compartilhados de todas as telas, incluindo ícones e cabeçalhos, estão em `views/common.js`. O arquivo `controller.js` gerencia os cliques, filtros, formulários e janelas; os nomes dos campos e atributos `data-*` conectam as telas ao comportamento da aplicação.

## Aplicar a identidade visual da equipe

1. Substitua os valores `--signal`, `--signal-hover`, `--signal-ink`, fundos e textos em `styles/theme.css` pelas cores oficiais.
2. Configure `--font-family`, `--mono`, tamanhos e raios de borda conforme a tipografia e os componentes adotados pela empresa. Para uma fonte local, coloque o arquivo em `brand/` e declare `@font-face` em `theme.css` usando o endereço `/brand/nome.woff2`.
3. Para editar o logotipo, coloque o arquivo oficial em `brand/` e referencie `/brand/logo.svg` (ou o formato correspondente) dentro da marca em `index.html`. Ajuste `--brand-logo-width` e o texto alternativo. O README da pasta `brand` possui um exemplo.
4. Ajuste larguras e espaços gerais em `theme.css` e `layout.css`. Para redesenhar uma tela, abra somente seu arquivo em `views/` e o estilo correspondente.

O servidor reúne os arquivos de estilo em uma única resposta e as telas em outra, seguindo a ordem declarada em `assets.cjs`. O navegador usa os endereços `/styles.css` e `/view.js`. Essa organização mantém a instalação simples, com JavaScript, CSS e HTML, e evita uma cadeia de compilação adicional.

Para conferir alterações localmente, execute `npm run check`, `npm test` e, com Docker iniciado, `docker compose up -d --build`.
