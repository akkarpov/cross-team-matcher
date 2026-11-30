-- A foreign INSERT transmits the columns of the foreign table. Declare only
-- wire fields so callers cannot set the receiver's result or processing time.
CREATE TABLE global.command_ingress (
    owner_region smallint, command_id uuid, source_region smallint,
    actor_id uuid, kind text, payload_hash text, payload jsonb
) PARTITION BY LIST(owner_region);
GRANT INSERT ON global.command_ingress TO matcher_worker;
