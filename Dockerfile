# Prepara o ambiente usado para executar o servidor da Engenharia.
FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src/ ./src/

ENV NODE_ENV=production \
    PILOT_HOST=0.0.0.0 \
    PILOT_PORT=8787

# Executa a aplicação como usuário comum do ambiente.
USER node
EXPOSE 8787
CMD ["node", "src/backend/server.cjs"]
