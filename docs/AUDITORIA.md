# Notas técnicas da revisão 1.2.2

## Classificação de conflitos (1.2.2)

Revisões individuais desatualizadas e alterações concorrentes no estado do registro retornam HTTP 409. O Monitoramento utiliza a categoria conflito de edição. Validações de preenchimento permanecem com HTTP 400 e duplicidades de serviço continuam classificadas como validação recusada, mesmo com HTTP 409.

Os testes verificam a resposta HTTP e o registro no Monitoramento para anotações, conclusões, edições, arquivamentos, reagendamentos e prospecções. Também conferem a classificação de uma anotação vazia como validação recusada e de uma tentativa de abertura duplicada. Uma importação de planilha rejeitada exclusivamente por revisões desatualizadas retorna HTTP 409.

## Concorrência de cartões (1.2.1)

- Edição, arquivamento, conclusão, retorno, anotação e reagendamento manual verificam a revisão da demanda. Prospecções e reagendamentos de empresas usam a revisão do cadastro correspondente, introduzida pela migração 009.
- A revisão individual também é atualizada por alterações SQL administrativas nas demandas e por inclusões externas no histórico. As operações coletivas continuam protegidas pela revisão global, e a importação mantém as revisões por linha e as validações transacionais. Requisições antigas sem revisão individual continuam sujeitas à revisão global.
- A sincronização das listas ocorre a cada 8 segundos em abas visíveis sem janelas abertas. Formulários abertos permanecem em edição. O Monitoramento conserva o intervalo de 30 segundos.
- O teste de concorrência envia nove operações independentes a partir da mesma revisão global, através de três instâncias do servidor, e verifica que todas são confirmadas. Repetições com revisão individual antiga e alterações coletivas desatualizadas são recusadas.
- A verificação no Chrome confirmou a conclusão e a edição de cartões diante de alterações em outras demandas. Uma alteração no próprio cartão impediu um reagendamento e preservou a anotação preenchida no formulário.

## Alterações da versão 1.2.0

- Anotações com revisão individual são inseridas na mesma transação que a revisão da demanda e a ocorrência de auditoria. A instância que gravou atualiza sua projeção. Outras instâncias recuperam somente as anotações das revisões consecutivas. Se houver lacunas ou alterações de outro tipo, a projeção é reconstruída.
- A lista operacional e o detalhe usam a mesma consulta de permissões SQL. Para N2 e N3, uma demanda própria aberta associa a empresa ao perfil, independentemente do prazo. As demais demandas abertas da empresa podem ser consultadas, respeitando as permissões de edição. O agrupamento da aba Demandas continua seguindo o dia da agenda.
- A razão social corrente está em companies.name. A migração guarda a grafia histórica divergente em company_name_at_migration e retira a coluna duplicada da demanda. Alterar o nome no cadastro incrementa as revisões das demandas relacionadas.
- Conclusões e reagendamentos das demandas passaram para demand_movements, com datas tipadas, chaves estrangeiras, verificações de tipo e histórico de inserção. A projeção da API mantém o formato utilizado pelas telas e KPIs. Nomes históricos de funcionários que já não possuem perfil são preservados durante a migração. A conta de execução só insere movimentações com os campos relacionais.
- A busca normaliza os acentos maiúsculos e minúsculos explicitamente. Funcionários inexistentes ou de nível incompatível são identificados antes da escrita, com mensagens específicas. As FKs permanecem como controle no banco.
- As migrações 005 a 008 complementam o modelo da versão 1.1.0. As quatro anteriores conservam seus checksums. O migrador mantém a separação entre as contas administrativa e de execução.

## Verificações locais

Oito casos de integração passaram em PostgreSQL 16 e 17. Os testes incluem autorização, concorrência, recusa de registros inválidos, migração de históricos, preservação da base legada, busca com acentos, nome de empresa e atualização incremental entre duas instâncias. O comando npm run check verificou 26 arquivos JavaScript. O npm audit --omit=dev retornou zero vulnerabilidades na data da execução.

Um ambiente Docker separado com PostgreSQL 17 permitiu cadastrar uma demanda, adicionar uma anotação, concluir a tarefa e consultar o histórico com a conta de execução. As permissões foram conferidas diretamente no PostgreSQL.

### Ensaio HTTP autenticado da versão 1.2.0

PostgreSQL 16 local, 11 perfis operacionais distintos, credenciais fictícias já autenticadas, 3 ciclos, 7.303 demandas, 1.347 empresas e 17.669 anotações na base inicial. Consultas de KPI e distribuição usaram o perfil coordenador. Foram 209 respostas HTTP 200, incluindo 11 gravações, e zero recargas completas da projeção depois da inicialização.

| Operação | p95 observado |
| --- | ---: |
| Revisão | 40 ms |
| Portal | 42 ms |
| Detalhe | 42 ms |
| Anotação | 119 ms |
| KPI | 50 ms |
| Projeção operacional | 190 ms |
| Distribuição | 24 ms |

Reprodução em uma base de teste já configurada no PowerShell:

```powershell
$env:LOAD_USERS='11'
$env:LOAD_CYCLES='3'
$env:LOAD_MIXED='1'
$env:LOAD_AUTHENTICATED='1'
npm run audit:load
```

## Limitações atuais

- A agenda, os KPIs e o cálculo de distribuição continuam operando sobre uma projeção completa em memória. Operações coletivas ainda usam a trava global. O histórico de demandas utilizado nessa projeção agora vem de tabelas relacionais. Migrar consultas operacionais e regras coletivas para SQL é uma mudança arquitetural adicional.
- O retorno operacional pode ser volumoso, especialmente para N1. A maior resposta do ensaio tinha cerca de 2,19 MB depois da descompressão. O p95 varia conforme ambiente, rede, navegador e volume de registros.
- O autovacuum é a manutenção de rotina. Monitoramento e manutenção seletiva foram mantidos para a coordenação.
- Autenticação corporativa, sincronização do Google Agenda, política de backup e importação da planilha real dependem da homologação da TI. As verificações acima foram realizadas com dados fictícios e não constituem certificação de produção.
