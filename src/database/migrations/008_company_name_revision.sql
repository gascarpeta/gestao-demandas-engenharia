CREATE FUNCTION advance_company_demand_revisions() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  UPDATE demands SET revision=revision+1 WHERE cnpj=NEW.cnpj;
  RETURN NEW;
END $$;

CREATE TRIGGER company_name_demand_revisions AFTER UPDATE OF name ON companies
FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
EXECUTE FUNCTION advance_company_demand_revisions();
