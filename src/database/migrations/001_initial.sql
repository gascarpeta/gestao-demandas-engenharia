-- Guarda a revisão atual, o último ID e as configurações de distribuição.
CREATE TABLE IF NOT EXISTS app_state (
  id integer PRIMARY KEY CHECK (id = 1),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  next_id integer NOT NULL CHECK (next_id > 0),
  catalog jsonb NOT NULL,
  last_distribution jsonb
);

-- Cadastro dos funcionários e seus níveis.
CREATE TABLE IF NOT EXISTS employees (
  name text PRIMARY KEY,
  position integer NOT NULL,
  data jsonb NOT NULL
);

-- Cadastro das empresas vinculadas às demandas.
CREATE TABLE IF NOT EXISTS companies (
  cnpj text PRIMARY KEY,
  data jsonb NOT NULL
);

-- Cada demanda possui seu próprio registro com prazo, responsável, status e histórico.
CREATE TABLE IF NOT EXISTS demands (
  id integer PRIMARY KEY,
  position integer NOT NULL,
  data jsonb NOT NULL CHECK ((data->>'id')::integer = id),
  search_text text NOT NULL,
  cnpj_search text NOT NULL,
  status text GENERATED ALWAYS AS (data->>'st') STORED,
  priority text GENERATED ALWAYS AS (data->>'pri') STORED,
  due text GENERATED ALWAYS AS (coalesce(data->>'ag', '')) STORED,
  responsible text GENERATED ALWAYS AS (data->>'resp') STORED,
  level text GENERATED ALWAYS AS (data->>'nivel') STORED,
  service text GENERATED ALWAYS AS (data->>'serv') STORED,
  revision integer GENERATED ALWAYS AS (coalesce((data->>'revision')::integer, 0)) STORED
);

-- Ajudam o banco a encontrar as demandas pelos filtros da aplicação.
CREATE INDEX IF NOT EXISTS demands_status_priority ON demands (status, priority, id DESC);
CREATE INDEX IF NOT EXISTS demands_status_due ON demands (status, due, id DESC);
CREATE INDEX IF NOT EXISTS demands_responsible_due ON demands (responsible, due, id);
CREATE INDEX IF NOT EXISTS demands_level_status ON demands (level, status, id);
CREATE INDEX IF NOT EXISTS demands_service ON demands (service);
CREATE INDEX IF NOT EXISTS demands_search ON demands USING gin (search_text public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS demands_cnpj_search ON demands USING gin (cnpj_search public.gin_trgm_ops);

-- Histórico de movimentações, falhas e manutenções.
CREATE TABLE IF NOT EXISTS operation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor text,
  operation text NOT NULL,
  demand_id integer,
  kind text NOT NULL CHECK (kind IN ('operation','validation','conflict','denied','technical','slow')),
  status integer NOT NULL,
  duration_ms integer,
  reason text
);
CREATE INDEX IF NOT EXISTS operation_events_date ON operation_events (occurred_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS operation_events_actor_date ON operation_events (actor,occurred_at DESC);
CREATE INDEX IF NOT EXISTS operation_events_kind_date ON operation_events (kind,occurred_at DESC);
CREATE INDEX IF NOT EXISTS operation_events_maintenance_date ON operation_events (occurred_at DESC) WHERE operation='maintenance' AND kind='operation';

-- Armazena os indicadores de desempenho por minuto.
CREATE TABLE IF NOT EXISTS monitor_minutes (
  minute timestamptz PRIMARY KEY,
  requests bigint NOT NULL DEFAULT 0,
  successful bigint NOT NULL DEFAULT 0,
  technical_errors bigint NOT NULL DEFAULT 0,
  rejected bigint NOT NULL DEFAULT 0,
  slow bigint NOT NULL DEFAULT 0,
  duration_ms bigint NOT NULL DEFAULT 0,
  max_ms integer NOT NULL DEFAULT 0,
  b50 bigint NOT NULL DEFAULT 0,
  b100 bigint NOT NULL DEFAULT 0,
  b250 bigint NOT NULL DEFAULT 0,
  b500 bigint NOT NULL DEFAULT 0,
  b1000 bigint NOT NULL DEFAULT 0,
  b_over bigint NOT NULL DEFAULT 0
);
