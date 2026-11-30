SELECT private.node_region() IN (1,2) AS regional \gset
\if :regional
-- Preserve legacy free-form names verbatim. Structured names are entered by
-- the editor; guessing name order during an upgrade would change personal data.
ALTER TABLE private.employee_private ADD COLUMN last_name text, ADD COLUMN first_name text, ADD COLUMN patronymic text,
    ADD CHECK ((last_name IS NULL)=(first_name IS NULL)),
    ADD CHECK (last_name IS NULL OR (btrim(last_name)<>'' AND btrim(first_name)<>'')),
    ADD CHECK (patronymic IS NULL OR first_name IS NOT NULL);

CREATE FUNCTION private.save_contacts(employee uuid, body jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,private AS $$
DECLARE n smallint:=private.node_region(); c private.employee_private;
BEGIN
    SELECT * INTO c FROM private.employee_private WHERE owner_region=n AND employee_id=employee FOR UPDATE;
    IF body?'contact_email' THEN c.contact_email:=nullif(btrim(body->>'contact_email'),''); END IF;
    IF body?'contact_phone' THEN c.contact_phone:=nullif(btrim(body->>'contact_phone'),''); END IF;
    IF body?'full_name' THEN
        c.full_name:=nullif(btrim(body->>'full_name'),'');
        c.last_name:=NULL; c.first_name:=NULL; c.patronymic:=NULL;
    END IF;
    IF body ?| ARRAY['last_name','first_name','patronymic'] THEN
        IF body?'last_name' THEN c.last_name:=nullif(btrim(body->>'last_name'),''); END IF;
        IF body?'first_name' THEN c.first_name:=nullif(btrim(body->>'first_name'),''); END IF;
        IF body?'patronymic' THEN c.patronymic:=nullif(btrim(body->>'patronymic'),''); END IF;
        IF c.last_name IS NOT NULL OR c.first_name IS NOT NULL OR c.patronymic IS NOT NULL THEN
            c.full_name:=concat_ws(' ',c.last_name,c.first_name,c.patronymic);
        ELSIF EXISTS(SELECT FROM private.employee_private WHERE owner_region=n AND employee_id=employee AND last_name IS NOT NULL) THEN
            c.full_name:=NULL;
        END IF;
    END IF;
    IF coalesce(c.full_name,c.contact_email,c.contact_phone,c.first_name,c.last_name,c.patronymic) IS NULL THEN
        DELETE FROM private.employee_private WHERE owner_region=n AND employee_id=employee;
        RETURN;
    END IF;
    INSERT INTO private.employee_private(owner_region,employee_id,full_name,last_name,first_name,patronymic,contact_email,contact_phone)
    VALUES(n,employee,c.full_name,c.last_name,c.first_name,c.patronymic,c.contact_email,c.contact_phone)
    ON CONFLICT(owner_region,employee_id) DO UPDATE SET
        (full_name,last_name,first_name,patronymic,contact_email,contact_phone)=
        (excluded.full_name,excluded.last_name,excluded.first_name,excluded.patronymic,excluded.contact_email,excluded.contact_phone);
END $$;
REVOKE ALL ON FUNCTION private.save_contacts(uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE f text; stmt text; BEGIN
    f:=pg_get_functiondef('private.dispatch(text,jsonb)'::regprocedure);
    FOREACH stmt IN ARRAY ARRAY[
        $old$INSERT INTO private.employee_private(owner_region,employee_id,full_name,contact_email,contact_phone) VALUES(n,employee,p->>'full_name',p->>'contact_email',p->>'contact_phone');$old$,
        $old$UPDATE private.employee_private SET full_name=CASE WHEN p?'full_name' THEN p->>'full_name' ELSE full_name END,contact_email=CASE WHEN p?'contact_email' THEN p->>'contact_email' ELSE contact_email END,contact_phone=CASE WHEN p?'contact_phone' THEN p->>'contact_phone' ELSE contact_phone END WHERE owner_region=n AND employee_id=employee;$old$] LOOP
        IF strpos(f,stmt)=0 THEN RAISE EXCEPTION 'Unexpected private profile dispatcher'; END IF;
        f:=replace(f,stmt,'PERFORM private.save_contacts(employee,p);');
    END LOOP;
    f:=replace(f,'PERFORM private.guard(employee);',
        $guard$IF action='employee.update' AND p?'version' THEN
            PERFORM 1 FROM global.employees WHERE owner_region=n AND employee_id=employee AND schedule_version=(p->>'version')::bigint FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict' USING ERRCODE='40001'; END IF;
        END IF;
        PERFORM private.guard(employee);$guard$);
    EXECUTE f;
    f:=pg_get_functiondef('private.process_command()'::regprocedure);
    EXECUTE replace(f,$old$NEW.payload-'full_name'$old$,$new$NEW.payload-'first_name'-'last_name'-'patronymic'-'full_name'$new$);
END $$;
\endif
