# Identidade visual

Coloque nesta pasta os arquivos oficiais da marca e fontes que serão utilizados na interface. A aplicação disponibiliza os formatos SVG, PNG, JPG, WebP, ICO, WOFF e WOFF2. Use nomes de arquivo simples, por exemplo `logo.svg`.

Para exibir o logotipo no menu, edite `../index.html`, dentro de `.brand`.

```html
<img class="brand-logo" src="/brand/logo.svg" alt="Logotipo da equipe">
```

O tamanho do logotipo é definido em `../styles/theme.css` pela variável `--brand-logo-width`.
