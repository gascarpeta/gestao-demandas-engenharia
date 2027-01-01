-- Metadados complementares não podem substituir campos relacionais na API.
ALTER TABLE employees ADD CONSTRAINT employees_extra_fields
  CHECK (NOT (extra ?| ARRAY['level','category','shift']));

ALTER TABLE companies ADD CONSTRAINT companies_extra_fields
  CHECK (NOT (extra ?| ARRAY['cnpj','razao','n1','prox','feita']));

ALTER TABLE demands ADD CONSTRAINT demands_extra_fields
  CHECK (NOT (extra ?| ARRAY['id','cnpj','razao','serv','nivel','pri','st','ag','done','resp','n1','notas','link','revision']));

ALTER TABLE demands ADD CONSTRAINT demands_event_arrays CHECK (
  (NOT extra ? 'completions' OR jsonb_typeof(extra->'completions')='array') AND
  (NOT extra ? 'reschedules' OR jsonb_typeof(extra->'reschedules')='array')
);

ALTER TABLE demand_notes ADD CONSTRAINT demand_notes_extra_fields
  CHECK (NOT (extra ?| ARRAY['author','kind','at','text']));
