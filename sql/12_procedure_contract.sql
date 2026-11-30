-- Public CALL interface. Reuse the transaction, authorization and idempotency
-- machinery of global.mutate so clients of the original JSON API keep working.
DO $$ DECLARE endpoint record; BEGIN
    FOR endpoint IN SELECT * FROM (VALUES
        ('p_send_invitation',ARRAY['invitation.create','terms.replace']),
        ('p_respond_invitation',ARRAY['invitation.respond']),
        ('p_request_participation_change',ARRAY['invitation.cancel','assignment.cancel','assignment.complete']),
        ('p_change_calendar',ARRAY['calendar.capacity','calendar.unavailability','calendar.remove']),
        ('p_save_employee',ARRAY['employee.create','employee.update','employee.skills']),
        ('p_save_project',ARRAY['project.create','project.update','project.transition','position.create','position.update']),
        ('p_save_review',ARRAY['review.create','review.update']),
        ('p_save_competency',ARRAY['competency.create','competency.update'])
    ) AS ops(name,actions) LOOP
        EXECUTE format($ddl$CREATE PROCEDURE global.%I(action text,payload jsonb,INOUT result jsonb)
            LANGUAGE plpgsql SET search_path=pg_catalog AS $proc$
            BEGIN
                IF action IS NULL OR action<>ALL(%L::text[]) THEN RAISE EXCEPTION 'payload_invalid' USING ERRCODE='22023'; END IF;
                result:=global.mutate(action,payload);
            END $proc$ $ddl$,endpoint.name,endpoint.actions);
        EXECUTE format('REVOKE ALL ON PROCEDURE global.%I(text,jsonb,jsonb) FROM PUBLIC',endpoint.name);
        EXECUTE format('GRANT EXECUTE ON PROCEDURE global.%I(text,jsonb,jsonb) TO matcher_app',endpoint.name);
    END LOOP;
END $$;

SELECT private.node_region() IN (1,2) AS regional \gset
\if :regional
CREATE PROCEDURE private.p_refresh_project_report(project uuid)
LANGUAGE sql SET search_path=pg_catalog AS $$ SELECT private.refresh_project_report(project) $$;
REVOKE ALL ON PROCEDURE private.p_refresh_project_report(uuid) FROM PUBLIC;
DO $$ DECLARE f text:=pg_get_functiondef('private.changed_project_report()'::regprocedure); BEGIN
    EXECUTE replace(f,'PERFORM private.refresh_project_report(project)','CALL private.p_refresh_project_report(project)');
END $$;

CREATE FUNCTION private.f_trusted_source() RETURNS smallint LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT CASE session_user WHEN 'transport_r1' THEN 1 WHEN 'transport_r2' THEN 2
        WHEN 'matcher_worker' THEN private.node_region() ELSE -1 END::smallint
$$;
REVOKE ALL ON FUNCTION private.f_trusted_source() FROM PUBLIC;
DO $$ DECLARE f text:=pg_get_functiondef('private.process_command()'::regprocedure); BEGIN
    EXECUTE regexp_replace(f,'source_login:=CASE session_user[^;]+;', 'source_login:=private.f_trusted_source();');
END $$;

-- Runs as matcher_worker with the caller's transport mapping. The complete
-- message comes from the source outbox and the result from the receiver.
CREATE FUNCTION private.f_deliver_command(message uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE m private.outbox; r global.processed_commands; source smallint:=private.node_region();
BEGIN
    SELECT * INTO STRICT m FROM private.outbox WHERE message_id=message;
    SELECT * INTO r FROM global.processed_commands WHERE owner_region=m.target_region AND source_region=source AND command_id=m.command_id;
    IF NOT FOUND THEN
        BEGIN
            IF m.target_region=source THEN
                INSERT INTO global.processed_commands(owner_region,source_region,command_id,actor_id,kind,payload_hash,payload)
                VALUES(m.target_region,source,m.command_id,m.actor_id,m.kind,m.payload_hash,m.payload);
            ELSE
                INSERT INTO global.command_ingress(owner_region,source_region,command_id,actor_id,kind,payload_hash,payload)
                VALUES(m.target_region,source,m.command_id,m.actor_id,m.kind,m.payload_hash,m.payload);
            END IF;
        EXCEPTION WHEN unique_violation THEN
            -- Concurrent delivery won the insert. Inspect its actual receipt below.
            NULL;
        END;
        SELECT * INTO STRICT r FROM global.processed_commands WHERE owner_region=m.target_region AND source_region=source AND command_id=m.command_id;
    END IF;
    IF (r.actor_id,r.kind,r.payload_hash) IS DISTINCT FROM (m.actor_id,m.kind,m.payload_hash) THEN
        RAISE EXCEPTION 'command_conflict' USING ERRCODE='23514';
    END IF;
    RETURN r.result;
END $$;
REVOKE ALL ON FUNCTION private.f_deliver_command(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.f_deliver_command(uuid) TO matcher_worker;
\endif
