ALTER TABLE companies ADD COLUMN revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0);

SELECT set_config('engineering.managed_write','on',true);
UPDATE companies SET extra=(extra-'revision')||jsonb_build_object('revision_at_migration',extra->'revision')
WHERE extra ? 'revision';
ALTER TABLE companies ADD CONSTRAINT companies_extra_revision CHECK (NOT extra ? 'revision');

CREATE FUNCTION advance_company_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.name,NEW.has_prospect,NEW.prospect_owner_id,NEW.next_prospect,NEW.last_prospect,NEW.extra)
     IS DISTINCT FROM
     (OLD.name,OLD.has_prospect,OLD.prospect_owner_id,OLD.next_prospect,OLD.last_prospect,OLD.extra) THEN
    NEW.revision := OLD.revision+1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER companies_record_revision BEFORE UPDATE ON companies
FOR EACH ROW EXECUTE FUNCTION advance_company_revision();

-- Alterações administrativas também precisam invalidar o cartão individual.
CREATE FUNCTION advance_external_demand_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('engineering.managed_write',true) IS DISTINCT FROM 'on' THEN
    IF (NEW.cnpj,NEW.service,NEW.level,NEW.priority,NEW.status,NEW.due,NEW.completed_on,
        NEW.responsible_id,NEW.opened_by_id,NEW.opened_at,NEW.link,NEW.extra,NEW.revision)
       IS DISTINCT FROM
       (OLD.cnpj,OLD.service,OLD.level,OLD.priority,OLD.status,OLD.due,OLD.completed_on,
        OLD.responsible_id,OLD.opened_by_id,OLD.opened_at,OLD.link,OLD.extra,OLD.revision) THEN
      NEW.revision := OLD.revision+1;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER demands_record_revision BEFORE UPDATE ON demands
FOR EACH ROW EXECUTE FUNCTION advance_external_demand_revision();

CREATE FUNCTION advance_external_history_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF current_setting('engineering.managed_write',true) IS DISTINCT FROM 'on' THEN
    UPDATE demands SET revision=revision+1 WHERE id IN (SELECT demand_id FROM inserted_history);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER notes_external_revision ON demand_notes;
CREATE TRIGGER notes_external_revision AFTER INSERT ON demand_notes
REFERENCING NEW TABLE AS inserted_history FOR EACH STATEMENT EXECUTE FUNCTION advance_external_history_revision();

DROP TRIGGER demand_movements_external_revision ON demand_movements;
CREATE TRIGGER demand_movements_external_revision AFTER INSERT ON demand_movements
REFERENCING NEW TABLE AS inserted_history FOR EACH STATEMENT EXECUTE FUNCTION advance_external_history_revision();
