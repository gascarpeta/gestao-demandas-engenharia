-- As funções também precisam funcionar quando o operador usa nomes qualificados
-- de tabelas a partir de uma conexão fora do search_path da aplicação.
ALTER FUNCTION service_identity(text) SET search_path FROM CURRENT;

CREATE OR REPLACE FUNCTION advance_external_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('engineering.managed_write', true) IS DISTINCT FROM 'on' THEN
    EXECUTE format('UPDATE %I.app_state SET revision=revision+1 WHERE id=1', TG_TABLE_SCHEMA);
  END IF;
  RETURN NULL;
END $$;
