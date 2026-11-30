ALTER TABLE global.invitations
    ADD COLUMN employee_active boolean,
    ADD COLUMN employee_activity_version bigint NOT NULL DEFAULT 0;
CREATE OR REPLACE VIEW search.invitations AS SELECT * FROM global.invitations;

SELECT private.node_region() IN (1,2) AS regional \gset
\if :regional
ALTER TABLE private.outbox DROP CONSTRAINT outbox_kind_check,
    ADD CHECK (kind IN ('OFFER','RESULT','CANCEL','COMPLETE','EMPLOYEE_ACTIVITY'));

CREATE SEQUENCE private.employee_activity_version;

CREATE FUNCTION private.queue_employee_activity(employee uuid, active boolean) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    INSERT INTO private.outbox(target_region,kind,actor_id,payload)
    SELECT a.project_region,'EMPLOYEE_ACTIVITY',private.actor_id(),
           jsonb_build_object('employee_id',employee,'active',active,
               'version',nextval('private.employee_activity_version'),
               'invitations',jsonb_agg(a.invitation_id ORDER BY a.invitation_id))
    FROM global.assignments a
    WHERE a.owner_region=private.node_region() AND a.employee_id=employee AND a.status IN ('ACTIVE','CONFLICT')
    GROUP BY a.project_region
$$;

CREATE FUNCTION private.employee_activity_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    PERFORM private.queue_employee_activity(NEW.employee_id,NEW.active);
    RETURN NULL;
END $$;

DO $$ DECLARE ns text:='r'||private.node_region()||'_data'; BEGIN
    EXECUTE format('CREATE TRIGGER notify_employee_activity AFTER UPDATE OF active ON %I.employees
        FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active)
        EXECUTE FUNCTION private.employee_activity_changed()',ns);
    EXECUTE format('ALTER POLICY transport_receipt_insert ON %I.processed_commands WITH CHECK (
        owner_region=%s AND kind IN (''OFFER'',''RESULT'',''CANCEL'',''COMPLETE'',''EMPLOYEE_ACTIVITY'')
        AND source_region=CASE session_user WHEN ''transport_r1'' THEN 1 WHEN ''transport_r2'' THEN 2 ELSE -1 END)',ns,private.node_region());
END $$;

ALTER FUNCTION private.receive(text,jsonb,smallint,uuid) RENAME TO receive_invitation;
CREATE FUNCTION private.receive(kind text,p jsonb,source smallint,actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n smallint:=private.node_region();
BEGIN
    IF kind <> 'EMPLOYEE_ACTIVITY' THEN
        RETURN private.receive_invitation(kind,p,source,actor);
    END IF;
    IF source NOT IN (1,2) OR jsonb_typeof(p->'active') IS DISTINCT FROM 'boolean'
        OR (p->>'version')::bigint IS NULL OR (p->>'version')::bigint < 1
        OR jsonb_typeof(p->'invitations') IS DISTINCT FROM 'array' OR p->>'employee_id' IS NULL THEN
        RAISE EXCEPTION 'payload_invalid' USING ERRCODE='22023';
    END IF;
    UPDATE global.invitations i SET employee_active=(p->>'active')::boolean,
        employee_activity_version=(p->>'version')::bigint
    WHERE i.owner_region=n AND i.employee_region=source AND i.employee_id=(p->>'employee_id')::uuid
        AND i.invitation_id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'invitations'))
        AND i.employee_activity_version < (p->>'version')::bigint;
    RETURN jsonb_build_object('ok',true);
END $$;

REVOKE ALL ON FUNCTION private.receive(text,jsonb,smallint,uuid),
    private.employee_activity_changed(),private.queue_employee_activity(uuid,boolean) FROM PUBLIC;

SELECT private.queue_employee_activity(employee_id,false) FROM global.employees
WHERE owner_region=private.node_region() AND NOT active;
\endif
