ALTER TABLE demand_notes ADD CONSTRAINT demand_notes_demand_id_pair UNIQUE (demand_id,id);

ALTER TABLE operation_events
  ADD COLUMN state_revision integer,
  ADD COLUMN note_id bigint,
  ADD COLUMN demand_revision integer,
  ADD CONSTRAINT operation_events_note_reference FOREIGN KEY (demand_id,note_id) REFERENCES demand_notes(demand_id,id),
  ADD CONSTRAINT operation_events_note_revision CHECK (
    (state_revision IS NULL AND note_id IS NULL AND demand_revision IS NULL) OR
    (state_revision IS NOT NULL AND note_id IS NOT NULL AND demand_id IS NOT NULL AND demand_revision IS NOT NULL
      AND state_revision > 0 AND demand_revision > 0
      AND operation='work:note' AND kind='operation' AND status=200)
  );

CREATE UNIQUE INDEX operation_events_note_revision_idx ON operation_events(state_revision)
  WHERE state_revision IS NOT NULL;
