CREATE TABLE demand_movements (
  demand_id integer NOT NULL REFERENCES demands(id),
  event_type text NOT NULL CHECK (event_type IN ('completion','reschedule')),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  occurred_on date NOT NULL,
  responsible_id bigint REFERENCES employees(id),
  actor_id bigint REFERENCES employees(id),
  responsible_label text,
  actor_label text,
  previous_due date,
  next_due date,
  recorded_at timestamptz,
  follow_up boolean NOT NULL DEFAULT false,
  note text,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (
    jsonb_typeof(metadata)='object' AND NOT metadata ?| ARRAY['date','resp','by','from','to','on','at','kind','note']
  ),
  PRIMARY KEY (demand_id,event_type,ordinal),
  CHECK (responsible_label IS NULL OR (responsible_id IS NULL AND btrim(responsible_label)<>'')),
  CHECK (actor_label IS NULL OR (actor_id IS NULL AND btrim(actor_label)<>'')),
  CHECK (
    (event_type='completion' AND previous_due IS NULL AND next_due IS NULL AND recorded_at IS NULL AND NOT follow_up AND note IS NULL) OR
    (event_type='reschedule' AND next_due IS NOT NULL AND recorded_at IS NOT NULL AND (actor_id IS NOT NULL OR actor_label IS NOT NULL)
      AND (previous_due IS NULL OR previous_due<>next_due))
  ),
  CHECK (NOT follow_up OR responsible_id IS NOT NULL OR responsible_label IS NOT NULL),
  CHECK (note IS NULL OR btrim(note)<>'')
);
CREATE INDEX demand_movements_period ON demand_movements(event_type,occurred_on,responsible_id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM demands d CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.extra->'reschedules','[]')) event
    WHERE event->>'kind' IS NOT NULL AND event->>'kind'<>'follow-up'
  ) THEN RAISE EXCEPTION 'O histórico contém tipos de reagendamento desconhecidos. Confira os registros antes de migrar.';
  END IF;
END $$;

-- Os nomes históricos sem perfil atual são preservados como rótulos, sem criar funcionários fictícios.
INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on,responsible_id,actor_id,responsible_label,actor_label,metadata)
SELECT d.id,'completion',n.ordinal,(n.event->>'date')::date,r.id,a.id,
  CASE WHEN r.id IS NULL THEN nullif(n.event->>'resp','') END,
  CASE WHEN a.id IS NULL THEN nullif(n.event->>'by','') END,n.event-ARRAY['date','resp','by']
FROM demands d CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.extra->'completions','[]')) WITH ORDINALITY n(event,ordinal)
LEFT JOIN employees r ON r.name=n.event->>'resp'
LEFT JOIN employees a ON a.name=n.event->>'by';

INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on,responsible_id,actor_id,responsible_label,actor_label,previous_due,next_due,recorded_at,follow_up,note,metadata)
SELECT d.id,'reschedule',n.ordinal,(n.event->>'on')::date,r.id,a.id,
  CASE WHEN r.id IS NULL THEN nullif(n.event->>'resp','') END,
  CASE WHEN a.id IS NULL THEN nullif(n.event->>'by','') END,nullif(n.event->>'from','')::date,(n.event->>'to')::date,
  (n.event->>'at')::timestamptz,coalesce(n.event->>'kind'='follow-up',false),n.event->>'note',n.event-ARRAY['on','resp','by','from','to','at','kind','note']
FROM demands d CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.extra->'reschedules','[]')) WITH ORDINALITY n(event,ordinal)
LEFT JOIN employees r ON r.name=n.event->>'resp'
LEFT JOIN employees a ON a.name=n.event->>'by';

SELECT set_config('engineering.managed_write','on',true);
UPDATE demands SET extra=extra-ARRAY['completions','reschedules'] WHERE extra ?| ARRAY['completions','reschedules'];
ALTER TABLE demands DROP CONSTRAINT demands_event_arrays;
ALTER TABLE demands ADD CONSTRAINT demands_no_movement_arrays CHECK (NOT extra ?| ARRAY['completions','reschedules']);

CREATE FUNCTION reject_movement_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'O histórico de movimentações é somente de inserção.' USING ERRCODE='55000';
END $$;
CREATE TRIGGER demand_movements_append_only BEFORE UPDATE OR DELETE ON demand_movements
FOR EACH ROW EXECUTE FUNCTION reject_movement_mutation();
CREATE TRIGGER demand_movements_external_revision AFTER INSERT ON demand_movements
FOR EACH STATEMENT EXECUTE FUNCTION advance_external_revision();
