# Gestão interna de demandas da Engenharia

> **[Acessar demonstração online](https://gestao-demandas-engenharia.vercel.app/) — Visualize o sistema com dados fictícios, sem instalação.**

Projeto de portfólio com dados fictícios e um catálogo genérico de serviços. Aplicação web para o coordenador e os funcionários N1, N2 e N3. Utiliza Node.js 24, JavaScript, HTML, CSS e PostgreSQL 17 com Docker Compose. Os registros de empresas identificam as demandas e prospecções atendidas pela Engenharia.

## Organização do projeto

```text
src/
  backend/      Servidor, autenticação e dados de homologação
  domain/       Regras de negócio da Engenharia
  frontend/     Interface, telas e ações do usuário
  database/     PostgreSQL, manutenção e monitoramento
tests/          Testes automatizados
tools/          Ferramentas de instalação, migração e testes de carga
integrations/   Integração com Google Planilhas
docs/           Notas técnicas e guias
```

Os arquivos principais de configuração e o inicializador ficam na raiz. Consulte as [notas técnicas](docs/AUDITORIA.md) para as alterações e os resultados das verificações locais.

## Demonstração pública

A demonstração usa apenas empresas, perfis e demandas fictícias. O catálogo contém os rótulos “Demanda 1” a “Demanda 21”. Na Vercel, a função expõe a interface e as consultas e bloqueia gravações no banco compartilhado. A instalação local mantém as ações de edição.

Para preparar um projeto PostgreSQL separado no Supabase, configure uma conexão administrativa temporária em `DATABASE_URL` e execute `npm ci` seguido de `node tools/prepare-portfolio-db.cjs`. O comando aplica as migrações e carrega 2.000 demandas fictícias em um banco vazio. Configure a função da Vercel com `DATABASE_URL` por meio de uma conta de leitura que possua acesso ao schema `engineering`, às tabelas e às sequências desse schema. Mantenha a conexão configurada no servidor.

A função verifica o certificado da conexão com o pooler do Supabase. O certificado público da autoridade certificadora está em `src/database/supabase-prod-ca.crt`. [Configuração de TLS do Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement)

Para adaptar a interface à identidade visual da sua equipe, consulte o [guia de alteração do frontend](docs/GUIA-FRONTEND.md). Comece por `src/frontend/styles/theme.css`, que controla as cores e a tipografia, e `src/frontend/styles/layout.css`, que controla o layout geral. As telas e seus estilos ficam separados por módulo.

## Executar a homologação local

Com Docker Desktop iniciado e Node.js instalado, abra `iniciar-piloto.cmd` ou execute na raiz do projeto:

```powershell
node tools/setup-local.cjs
docker compose stop piloto
docker compose up -d --build
```

Acesse [http://127.0.0.1:8789](http://127.0.0.1:8789). O assistente gera credenciais do PostgreSQL aleatórias em `.env` se o arquivo ainda estiver ausente e configura a demonstração local com dados fictícios. O modo de demonstração deve permanecer restrito ao computador de homologação.

O banco funciona no serviço `postgres`. O serviço de execução única `migracoes` usa uma conta administrativa separada e termina antes do início do serviço `piloto`. A conta da aplicação recebe permissões DML e não possui permissão de criação no banco ou no schema. A porta do PostgreSQL é vinculada ao loopback para depuração local. Os dados persistem no volume `engenharia-postgres` após reinícios. `docker compose down` encerra os serviços e mantém o volume.

Para bases criadas a partir desta edição de portfólio, faça backup do banco e interrompa o servidor antigo antes de migrar. A migração converte os dados existentes em uma transação; se houver registros inválidos ou duplicados, ela falha e reverte as alterações. A aplicação recusa inicializar com uma versão ou checksum de schema divergente.

Na aba **Demandas**, N1 acompanha as pendências que abriu para as empresas de sua agenda. N2 e N3 consultam todas as pendências em aberto das empresas que constam na respectiva agenda do dia útil, incluindo demandas de outros níveis. A lista é agrupada e paginada por empresa; as linhas são carregadas visualmente ao expandir os grupos. As operações continuam sujeitas às permissões do perfil.

Um provedor pode ter vários serviços em andamento, mas apenas uma demanda aberta por serviço e CNPJ. Tentativas duplicadas de abertura, edição ou reabertura são recusadas, inclusive por importação da planilha ou em acessos simultâneos. O número da demanda existente aparece no aviso e no Monitoramento da coordenação. O histórico de demandas concluídas ou arquivadas permite novas aberturas.

## Persistência e desempenho

As migrações SQL versionadas estão em `src/database/migrations/`, com histórico e checksum em `schema_migrations`. O modelo separa funcionários, empresas, demandas, anotações e movimentações em `employees`, `companies`, `demands`, `demand_notes` e `demand_movements`. As demandas têm chaves estrangeiras, datas tipadas e índice único parcial para serviço aberto por CNPJ. A razão social corrente vem do cadastro único da empresa. Anotações, conclusões e reagendamentos das demandas são registros de inserção imutáveis. Metadados complementares e o histórico de prospecção continuam em JSONB. Os IDs de funcionários são estáveis, e o nome ainda identifica o acesso na interface até a integração de identidade.

Novas demandas recebem IDs da sequência PostgreSQL. As gravações em lote continuam usando uma trava global transacional. Anotações com revisão explícita usam trava por demanda e atualizam a projeção em memória. Outras instâncias recuperam as notas pelas revisões registradas no histórico de operações. Uma alteração de outro tipo ou lacuna de revisões pode exigir recarga completa. Consultas de detalhe, portal e revisão usam SQL parametrizado. A lista operacional e o detalhe compartilham a mesma regra de leitura, incluindo as pendências relacionadas às empresas das demandas abertas dos funcionários N2 e N3. O portal exibe os metadados para usuários autenticados. A agenda, KPIs e distribuição ainda usam o estado operacional em memória.

Edição, arquivamento, conclusão, retorno e reagendamento manual de uma demanda utilizam a revisão individual do cartão. Prospecções e reagendamentos de empresas verificam a revisão do cadastro correspondente. As operações coletivas continuam protegidas pela revisão global ou pelas revisões das linhas importadas. Os cartões abertos preservam o formulário, e as listas em uso são sincronizadas a cada 8 segundos quando não há janelas abertas. O Monitoramento mantém o intervalo de 30 segundos.

## Monitoramento da coordenação

O perfil Coordenador possui o módulo **Monitoramento** com atualização automática a cada 30 segundos enquanto estiver visível. O painel apresenta a saúde da conexão com o PostgreSQL, requisições, latência p95 em faixas, ocorrências lentas a partir de 500 ms, falhas técnicas e operações recusadas. O histórico permite filtrar por funcionário, tipo e período e abrir a demanda vinculada.

As movimentações persistidas são registradas na mesma transação da alteração, com a identidade do perfil e o identificador da demanda quando aplicável. Conflitos de edição retornam HTTP 409 e são registrados como conflitos. Dados inválidos retornam HTTP 400 e são registrados como validação recusada. Demandas duplicadas retornam HTTP 409 com classificação de validação. Acessos negados, falhas técnicas e respostas lentas também possuem categoria e horário. O conteúdo das anotações e as credenciais ficam fora desses registros. A persistência agregada de métricas ocorre em intervalos de 10 segundos, com fila limitada e indicador de descartes. Uma interrupção abrupta do processo pode perder métricas ainda em memória, enquanto as movimentações confirmadas continuam registradas no banco.

O endpoint `GET /healthz` responde a verificações de saúde do Docker e da infraestrutura interna. A equipe de TI deve supervisionar esse endpoint por um monitor externo ao processo para detectar interrupções completas e medir disponibilidade histórica. O armazenamento do histórico de ocorrências segue a política de retenção aprovada pela empresa.

O botão **Manutenção leve** permanece disponível para o coordenador. A rotina verifica as estatísticas e executa `ANALYZE` seletivamente apenas quando a conta possui a permissão correspondente à versão do PostgreSQL. Funciona no PostgreSQL 16 e 17, adiando operações sem privilégio. O autovacuum e autoanalyze continuam responsáveis pela manutenção de rotina. O botão não precisa ser utilizado no funcionamento normal.

## Configurar ambiente interno corporativo

Use `.env.example` como referência e configure senhas diferentes para a administração do banco e a conta da aplicação. Para uma base nova, mantenha `PILOT_SEED=empty`. O modo `individual` é o padrão do servidor.

Gere uma credencial para cada perfil usando `node tools/gerar-senha.cjs`. Configure `PILOT_PROFILE_HASHES` como objeto JSON com o nome exato de cada perfil e seu hash scrypt. Em arquivo `.env`, use aspas simples ao redor do JSON para preservar os caracteres `$` dos hashes. O coordenador inicial usa o perfil `Coordenador` e pode cadastrar os perfis operacionais. Cada perfil deve receber sua credencial própria.

O servidor valida o perfil autenticado e as permissões da operação. No ambiente corporativo, utilize TLS, proxy reverso e as políticas de rede e de acesso aprovadas pela TI. Se houver proxy com TLS, configure `PILOT_PUBLIC_ORIGIN` com a origem HTTPS externa exata. Acesso por Google Workspace e sincronização de Google Agenda permanecem integrações a implementar.

Em um PostgreSQL gerenciado pela empresa (16 ou 17), configure `DATABASE_URL` ou as variáveis `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` e `PGPASSWORD`. Use uma conexão administrativa separada para aplicar `npm run db:migrate`, com `PG_RUNTIME_ROLE` indicando a conta da aplicação. A conta de migração deve possuir os objetos do schema, poder criar a extensão `pg_trgm` se necessário e delegar as permissões DML à conta de execução. Em seguida inicie `npm start` com as credenciais da conta de execução. Não forneça a credencial administrativa ao servidor.

## Migrar a base local legada para PostgreSQL

A migração de uma base local anterior é opcional e preserva IDs, perfis, histórico, revisões e anotações. O arquivo de origem é aberto somente para leitura; a operação exige um schema PostgreSQL migrado e vazio. Execute primeiro o serviço do banco e `npm run db:migrate` com a conta administrativa. Configure a conexão com a conta de execução e informe o caminho do arquivo de origem:

```powershell
npm ci
npm run migrate:pilot -- "C:\caminho\base-local.sqlite"
```

Confira as contagens apresentadas pela ferramenta. Para migrar a planilha corporativa, o mapeamento e a qualidade dos dados precisam ser homologados em um ambiente próprio.

## Verificações

Com acesso a um banco PostgreSQL exclusivo de testes (16 ou 17), uma conta de teste com permissão para criar e remover schemas temporários e as variáveis de conexão configuradas:

```powershell
npm ci
npm run check
npm test
npm audit --omit=dev
npm run audit:load
```

Os testes e o teste de carga criam schemas temporários próprios, com dados fictícios e remoção automática após o término. Para ajustar o número de sessões simultâneas, defina `LOAD_USERS` (1 a 100). Para executar leituras e gravações misturadas, defina `LOAD_MIXED=1`; `LOAD_CYCLES` controla o número de ciclos por sessão. O relatório técnico apresenta os resultados efetivamente medidos.
