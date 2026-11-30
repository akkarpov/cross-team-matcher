SELECT private.node_region()<>0 AS is_region \gset
\if :is_region
-- An invitation UUID is unique at its project owner, not across both regions.
DO $$ DECLARE ns text:='r'||private.node_region()||'_data'; old_fk text; old_unique text; BEGIN
    SELECT conname INTO STRICT old_fk FROM pg_constraint WHERE
        conrelid=format('%I.assignments',ns)::regclass AND confrelid=format('%I.invitation_responses',ns)::regclass;
    SELECT conname INTO STRICT old_unique FROM pg_constraint WHERE
        conrelid=format('%I.assignments',ns)::regclass AND contype='u';
    EXECUTE format('ALTER TABLE %I.assignments DROP CONSTRAINT %I, DROP CONSTRAINT %I',ns,old_fk,old_unique);
    EXECUTE format('ALTER TABLE %I.invitation_responses DROP CONSTRAINT invitation_responses_pkey,
        ADD PRIMARY KEY(owner_region,project_region,invitation_id), ADD UNIQUE(owner_region,project_region,invitation_id,employee_id)',ns);
    EXECUTE format('ALTER TABLE %1$I.assignments ADD UNIQUE(owner_region,project_region,invitation_id),
        ADD FOREIGN KEY(owner_region,project_region,invitation_id,employee_id)
        REFERENCES %1$I.invitation_responses(owner_region,project_region,invitation_id,employee_id)',ns);
END $$;

CREATE FUNCTION private.response_result(invitation uuid,source smallint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,private AS $$
 SELECT jsonb_build_object('invitation_id',r.invitation_id,'employee_id',r.employee_id,'project_id',r.project_id,
    'position_id',r.position_id,'decision',r.decision,'terms_version',r.terms_version,'terms_hash',r.terms_hash,
    'source_version',r.source_version,'assignment_id',r.assignment_id,'assignment_status',a.status)
 FROM global.invitation_responses r LEFT JOIN global.assignments a
 ON a.owner_region=r.owner_region AND a.assignment_id=r.assignment_id
 WHERE r.owner_region=private.node_region() AND r.project_region=source AND r.invitation_id=invitation
$$;
REVOKE ALL ON FUNCTION private.response_result(uuid,smallint) FROM PUBLIC;

DO $$ DECLARE f text; BEGIN
    f:=pg_get_functiondef('private.receive(text,jsonb,smallint,uuid)'::regprocedure);
    -- RESULT operates on the project owner's invitation. The remaining
    -- branches operate on an employee owner's copy of a particular offer.
    f:=replace(f,'FROM global.invitation_responses WHERE owner_region=n AND invitation_id=inv_id',
                 'FROM global.invitation_responses WHERE owner_region=n AND project_region=source AND invitation_id=inv_id');
    f:=replace(f,'FROM global.assignments WHERE owner_region=n AND invitation_id=inv_id',
                 'FROM global.assignments WHERE owner_region=n AND project_region=source AND invitation_id=inv_id');
    f:=replace(f,'WHERE owner_region=n AND invitation_id=inv_id AND','WHERE owner_region=n AND project_region=source AND invitation_id=inv_id AND');
    EXECUTE replace(f,'private.response_result(inv_id)','private.response_result(inv_id,source)');

    f:=pg_get_functiondef('private.dispatch(text,jsonb)'::regprocedure);
    f:=replace(f,$a$SELECT * INTO resp FROM global.invitation_responses WHERE owner_region=n AND invitation_id=(p->>'invitation_id')::uuid;$a$,
    $b$BEGIN
        SELECT * INTO STRICT resp FROM global.invitation_responses WHERE owner_region=n
            AND invitation_id=(p->>'invitation_id')::uuid AND employee_id=employee
            AND (NOT p?'project_region' OR project_region=(p->>'project_region')::smallint);
        EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
                  WHEN too_many_rows THEN RAISE EXCEPTION 'Укажите регион проекта' USING ERRCODE='22023';
        END;$b$);
    f:=replace(f,'WHERE owner_region=n AND invitation_id=resp.invitation_id','WHERE owner_region=n AND project_region=resp.project_region AND invitation_id=resp.invitation_id');
    f:=replace(f,'WHERE owner_region=n AND invitation_id=replacement','WHERE owner_region=n AND project_region=resp.project_region AND invitation_id=replacement');
    f:=replace(f,'private.response_result(resp.invitation_id)','private.response_result(resp.invitation_id,resp.project_region)');
    f:=replace(f,'private.response_result(replacement)','private.response_result(replacement,resp.project_region)');
    -- The calendar exemption identifies the one assignment being replaced.
    f:=replace(f,$a$(resp.terms_snapshot->>'hours_per_week')::numeric,replacement)$a$,
                 $b$(resp.terms_snapshot->>'hours_per_week')::numeric,old_a.assignment_id)$b$);
    EXECUTE f;

    f:=pg_get_functiondef('private.calendar_fits(uuid,date,date,numeric,uuid)'::regprocedure);
    EXECUTE replace(f,'a.invitation_id<>exclude_invitation','a.assignment_id<>exclude_invitation');
    SELECT pg_get_functiondef(p.oid) INTO STRICT f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.prosrc LIKE '%private.response_result(a.invitation_id)%';
    f:=replace(f,'private.response_result(a.invitation_id)','private.response_result(a.invitation_id,a.project_region)');
    EXECUTE replace(f,'AND invitation_id=a.invitation_id','AND project_region=a.project_region AND invitation_id=a.invitation_id');
END $$;

-- Snapshot checks run again at consent. A candidate search reserves no time.
DO $$ DECLARE f text; BEGIN
    SELECT pg_get_functiondef(p.oid) INTO STRICT f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.proname='offer';
    f:=replace(f,'hash:=private.command_hash(terms);',$guard$
        IF NOT EXISTS(SELECT FROM jsonb_array_elements_text(terms->'competency_ids') x(id)
            JOIN cat.competencies c ON c.competency_id=x.id::uuid WHERE c.active AND c.kind='SKILL') THEN
            RAISE EXCEPTION 'Для приглашения укажите хотя бы один активный навык' USING ERRCODE='23514';
        END IF;
        hash:=private.command_hash(terms);
    $guard$);
    EXECUTE f;
END $$;
\endif
