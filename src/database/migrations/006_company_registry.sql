-- Mantém a grafia histórica quando ela diverge do cadastro da empresa.
SELECT set_config('engineering.managed_write','on',true);

UPDATE demands d SET extra=d.extra||jsonb_build_object('company_name_at_migration',d.company_name)
FROM companies c WHERE c.cnpj=d.cnpj AND c.name<>d.company_name;

ALTER TABLE demands DROP COLUMN search_text;
ALTER TABLE demands DROP COLUMN company_name;

CREATE OR REPLACE FUNCTION search_normalize(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(translate(value,
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
    'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn'))
$$;

UPDATE demands SET service=service;
ALTER TABLE demands ADD COLUMN search_text text GENERATED ALWAYS AS (
  search_normalize(id::text||' '||service||' '||company_display(cnpj)||' '||status||' '||level)
) STORED;

CREATE INDEX demands_search ON demands USING gin (search_text public.gin_trgm_ops);
CREATE INDEX companies_name_search ON companies USING gin (search_normalize(name) public.gin_trgm_ops);
