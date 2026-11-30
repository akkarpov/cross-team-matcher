SELECT private.node_region()=0 AS is_center \gset
ALTER TABLE private.accounts ADD UNIQUE(owner_region,account_id), ADD UNIQUE(owner_region,employee_id),
    ADD FOREIGN KEY(owner_region) REFERENCES cat.regions(region_id);
ALTER TABLE global.workflow_events ADD COLUMN object_region smallint, ADD COLUMN actor_region smallint,
    ADD COLUMN command_source_region smallint, ADD COLUMN command_id uuid;
ALTER TABLE global.reviews ADD COLUMN invitation_id uuid;

CREATE OR REPLACE FUNCTION private.event(object_kind text,object_uuid uuid,event_name text,
    event_details jsonb DEFAULT '{}',object_ver bigint DEFAULT 1,event_actor uuid DEFAULT private.actor_id())
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
    INSERT INTO global.workflow_events(owner_region,object_type,object_region,object_id,object_version,
        actor_region,actor_id,command_source_region,command_id,event_type,details)
    VALUES(private.node_region(),object_kind,private.node_region(),object_uuid,object_ver,
        CASE WHEN event_actor IS NOT NULL THEN coalesce(nullif(current_setting('matcher.source',true),'')::smallint,private.node_region()) END,
        event_actor,nullif(current_setting('matcher.source',true),'')::smallint,
        nullif(current_setting('matcher.command',true),'')::uuid,event_name,event_details)
$$;

\if :is_center
-- Keep retries of catalog operations local to C, in its existing audit log.
-- Each receipt uses object_id for its command key and an independent event UUID.
ALTER TABLE private.accounts ADD CHECK(employee_id IS NULL);
CREATE UNIQUE INDEX catalog_command_identity ON private.catalog_events(object_id) WHERE object_type='catalog_command';
INSERT INTO private.catalog_events(owner_region,object_type,object_region,object_id,actor_region,actor_id,event_type,occurred_at,details)
SELECT 0,'catalog_command',0,command_id,CASE WHEN actor_id IS NOT NULL THEN 0 END,actor_id,kind,processed_at,
       jsonb_build_object('hash',payload_hash,'result',result) FROM private.processed_commands;

CREATE OR REPLACE FUNCTION global.mutate(action text,payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE id uuid:=coalesce((payload->>'command_id')::uuid,gen_random_uuid()); body jsonb:=payload-'command_id';
        audit private.catalog_events; digest text:=private.command_hash(body); value jsonb;
BEGIN
    PERFORM private.assert_role('CATALOG_ADMIN');
    IF action NOT IN ('competency.create','competency.update') THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
    END IF;
    INSERT INTO private.catalog_events(owner_region,object_region,object_id,object_type,actor_region,actor_id,event_type,details)
    VALUES(0,0,id,'catalog_command',0,private.actor_id(),'LOCAL.'||action,jsonb_build_object('hash',digest))
    ON CONFLICT (object_id) WHERE object_type='catalog_command' DO NOTHING;
    IF FOUND THEN
        IF action='competency.update' AND body?'version' THEN
            PERFORM 1 FROM cat.competencies WHERE competency_id=(body->>'competency_id')::uuid
                AND version=(body->>'version')::bigint FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict' USING ERRCODE='40001'; END IF;
        END IF;
        value:=private.dispatch(action,body);
        UPDATE private.catalog_events SET details=details||jsonb_build_object('result',value)
        WHERE object_type='catalog_command' AND object_id=id;
    ELSE
        SELECT * INTO STRICT audit FROM private.catalog_events WHERE object_type='catalog_command' AND object_id=id;
        IF audit.actor_id IS DISTINCT FROM private.actor_id() OR audit.event_type<>'LOCAL.'||action OR audit.details->>'hash'<>digest THEN
            RAISE EXCEPTION 'command_conflict' USING ERRCODE='23514';
        END IF;
        value:=audit.details->'result';
    END IF;
    RETURN value||jsonb_build_object('command_id',id);
END $$;
DO $$ BEGIN
    IF EXISTS(SELECT FROM private.employee_private) OR EXISTS(SELECT FROM private.outbox) THEN
        RAISE EXCEPTION 'Unexpected regional data on C: review it before upgrading';
    END IF;
END $$;
DROP TABLE private.processed_commands, private.employee_private, private.outbox;
UPDATE private.catalog_events SET object_region=0,actor_region=CASE WHEN actor_id IS NOT NULL THEN 0 END;
-- Application SQL on C may read reports only through the actor-gated views.
REVOKE SELECT ON ALL TABLES IN SCHEMA global,search FROM matcher_app;
DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['employees','assignments','project_reports'] LOOP
        EXECUTE format('CREATE OR REPLACE VIEW analytics.%I AS
            SELECT * FROM r1_data.%I WHERE private.has_role(''ANALYST'')
            UNION ALL SELECT * FROM r2_data.%I WHERE private.has_role(''ANALYST'')',t,t,t);
    END LOOP;
END $$;
\else
ALTER TABLE private.outbox ADD COLUMN payload_hash text GENERATED ALWAYS AS (private.command_hash(payload)) STORED,
    ADD COLUMN lease_until timestamptz, ADD CHECK(attempts>=0), ADD CHECK(kind IN ('OFFER','RESULT','CANCEL','COMPLETE')),
    ADD FOREIGN KEY(target_region) REFERENCES cat.regions(region_id);

-- Set the audit context inside receipt processing, after authenticating the
-- command through the existing receiver checks. All changes share its commit.
DO $$ DECLARE definition text:=pg_get_functiondef('private.process_command()'::regprocedure); BEGIN
    EXECUTE replace(definition,'IF NEW.kind LIKE',
        'PERFORM set_config(''matcher.source'',NEW.source_region::text,true);
         PERFORM set_config(''matcher.command'',NEW.command_id::text,true);
         IF NEW.kind LIKE');
END $$;

DO $$ DECLARE n smallint:=private.node_region(); ns text:='r'||n||'_data'; BEGIN
    EXECUTE format('UPDATE %I.workflow_events SET object_region=owner_region',ns);
    -- Old events did not record the region of remote actors; only backfill
    -- an actor region where the actor is identifiable in the local accounts.
    EXECUTE format('UPDATE %I.workflow_events e SET actor_region=e.owner_region FROM private.accounts a WHERE a.account_id=e.actor_id',ns);
    EXECUTE format('ALTER TABLE %1$I.workflow_events ALTER object_region SET NOT NULL,
        ADD FOREIGN KEY(owner_region,command_source_region,command_id) REFERENCES %1$I.processed_commands(owner_region,source_region,command_id),
        ADD FOREIGN KEY(object_region) REFERENCES cat.regions(region_id),
        ADD FOREIGN KEY(actor_region) REFERENCES cat.regions(region_id),
        ADD CHECK((command_source_region IS NULL)=(command_id IS NULL))',ns);
    EXECUTE format('ALTER TABLE %I.employees ADD FOREIGN KEY(owner_region) REFERENCES cat.regions(region_id)',ns);
    EXECUTE format('ALTER TABLE %I.projects ADD FOREIGN KEY(owner_region,manager_id) REFERENCES private.accounts(owner_region,account_id),
        ADD FOREIGN KEY(owner_region) REFERENCES cat.regions(region_id)',ns);
    EXECUTE format('ALTER TABLE %I.invitations ADD FOREIGN KEY(employee_region) REFERENCES cat.regions(region_id)',ns);
    EXECUTE format('ALTER TABLE %I.invitation_responses ADD FOREIGN KEY(project_region) REFERENCES cat.regions(region_id)',ns);
    EXECUTE format('ALTER TABLE %I.processed_commands ADD FOREIGN KEY(owner_region) REFERENCES cat.regions(region_id),
        ADD FOREIGN KEY(source_region) REFERENCES cat.regions(region_id)',ns);
    EXECUTE format('UPDATE %1$I.reviews r SET invitation_id=i.invitation_id FROM %1$I.invitations i
        WHERE i.owner_region=r.owner_region AND i.assignment_id=r.assignment_id AND i.employee_region=r.employee_region',ns);
    EXECUTE format('ALTER TABLE %1$I.reviews ALTER invitation_id SET NOT NULL, ADD UNIQUE(owner_region,invitation_id),
        ADD UNIQUE(owner_region,employee_region,assignment_id),
        ADD FOREIGN KEY(owner_region,invitation_id) REFERENCES %1$I.invitations(owner_region,invitation_id),
        ADD FOREIGN KEY(owner_region,author_id) REFERENCES private.accounts(owner_region,account_id),
        ADD FOREIGN KEY(employee_region) REFERENCES cat.regions(region_id)',ns);
END $$;

DO $$ DECLARE f text:=pg_get_functiondef('private.dispatch(text,jsonb)'::regprocedure); BEGIN
    f:=replace(f,'review_id,project_id,employee_region','review_id,project_id,invitation_id,employee_region');
    f:=replace(f,'VALUES(n,id,project,inv.employee_region','VALUES(n,id,project,inv.invitation_id,inv.employee_region');
    EXECUTE f;
END $$;
\endif
