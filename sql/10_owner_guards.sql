SELECT private.node_region() IN (1,2) AS regional \gset
\if :regional

CREATE FUNCTION private.validate_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous text; following text; allowed boolean;
BEGIN
    IF TG_TABLE_NAME='invitation_responses' THEN
        previous:=OLD.decision; following:=NEW.decision;
    ELSE
        previous:=OLD.status; following:=NEW.status;
    END IF;
    IF TG_OP='UPDATE' AND previous=following THEN RETURN NEW; END IF;
    IF TG_OP='INSERT' THEN
        allowed:=CASE TG_TABLE_NAME
            WHEN 'assignments' THEN following='ACTIVE'
            WHEN 'invitation_responses' THEN following IN ('PENDING','CANCELLED','REJECTED')
            ELSE following='PENDING' END;
    ELSIF TG_TABLE_NAME='assignments' THEN
        allowed:=previous IN ('ACTIVE','CONFLICT') AND following IN ('ACTIVE','CONFLICT','CANCELLED','COMPLETED');
    ELSE
        -- RESULT messages may arrive out of order. An invitation can go
        -- directly from PENDING to the owner's already confirmed final state.
        allowed:=CASE previous
            WHEN 'PENDING' THEN following IN ('ACCEPTED','DECLINED','CANCELLING','CANCELLED','REJECTED')
                OR (TG_TABLE_NAME='invitations' AND following IN ('COMPLETED','REPLACED'))
            WHEN 'ACCEPTED' THEN following IN ('CANCELLING','CANCELLED','COMPLETED','REPLACED')
            WHEN 'CANCELLING' THEN following IN ('CANCELLED','COMPLETED','DECLINED','REJECTED','REPLACED')
            ELSE false END;
    END IF;
    IF NOT allowed THEN RAISE EXCEPTION 'invalid_transition: % -> %', previous,following USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION private.check_assignment_terms() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r global.invitation_responses;
BEGIN
    IF TG_OP='UPDATE' AND (OLD.owner_region,OLD.assignment_id,OLD.project_region,OLD.invitation_id)
        IS DISTINCT FROM (NEW.owner_region,NEW.assignment_id,NEW.project_region,NEW.invitation_id) THEN
        RAISE EXCEPTION 'terms_mismatch' USING ERRCODE='23514';
    END IF;
    SELECT * INTO STRICT r FROM global.invitation_responses WHERE owner_region=NEW.owner_region
        AND project_region=NEW.project_region AND invitation_id=NEW.invitation_id;
    IF (NEW.employee_id,NEW.project_id,NEW.position_id,NEW.terms_version,NEW.date_from,NEW.date_to,NEW.hours_per_week)
        IS DISTINCT FROM (r.employee_id,r.project_id,r.position_id,r.terms_version,
            (r.terms_snapshot->>'date_from')::date,(r.terms_snapshot->>'date_to')::date,
            (r.terms_snapshot->>'hours_per_week')::numeric) THEN
        RAISE EXCEPTION 'terms_mismatch' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION private.review_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='INSERT' OR (OLD.rating,OLD.comment) IS DISTINCT FROM (NEW.rating,NEW.comment) THEN
        PERFORM private.event('review',NEW.review_id,CASE TG_OP WHEN 'INSERT' THEN 'REVIEW.CREATE' ELSE 'REVIEW.UPDATE' END,
            jsonb_build_object('before',CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) END,'after',to_jsonb(NEW)),NEW.version);
    END IF;
    RETURN NULL;
END $$;

DO $$ DECLARE ns text:='r'||private.node_region()||'_data'; t text; f text;
    old_event text:=$stmt$PERFORM private.event('review',id,upper(action),jsonb_build_object('before',old_json,'after',row_json),COALESCE((row_json->>'version')::bigint,1));$stmt$;
BEGIN
    FOREACH t IN ARRAY ARRAY['invitations','invitation_responses','assignments'] LOOP
        EXECUTE format('CREATE TRIGGER t_validate_transition BEFORE INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION private.validate_transition()',ns,t);
    END LOOP;
    EXECUTE format('CREATE TRIGGER t_freeze_terms BEFORE INSERT OR UPDATE ON %I.assignments FOR EACH ROW EXECUTE FUNCTION private.check_assignment_terms()',ns);
    EXECUTE format('CREATE TRIGGER t_review_audit AFTER INSERT OR UPDATE ON %I.reviews FOR EACH ROW EXECUTE FUNCTION private.review_audit()',ns);
    f:=pg_get_functiondef('private.dispatch(text,jsonb)'::regprocedure);
    IF strpos(f,old_event)=0 THEN RAISE EXCEPTION 'Unexpected review dispatcher'; END IF;
    EXECUTE replace(f,old_event,'');
END $$;

REVOKE ALL ON FUNCTION private.validate_transition(),private.check_assignment_terms(),private.review_audit() FROM PUBLIC;
\endif
