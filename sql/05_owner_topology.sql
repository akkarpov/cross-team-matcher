\set ON_ERROR_STOP on
-- Rebind consumers before retiring the old non-authoritative heap copies.
CREATE OR REPLACE VIEW search.employee_profiles AS
SELECT e.*, e.owner_region AS source_region, e.updated_at AS source_updated_at,
       e.owner_region=private.node_region() AS is_local FROM global.employees e;
DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['employee_competencies','capacity_periods','unavailability_periods',
        'projects','project_positions','position_competencies','invitations','invitation_responses',
        'assignments','workflow_events','reviews'] LOOP
        EXECUTE format('CREATE OR REPLACE VIEW search.%I AS SELECT * FROM global.%I',t,t);
    END LOOP;
END $$;
DROP VIEW analytics.project_summary, analytics.regional_summary, analytics.invitation_funnel, analytics.competency_demand;
DO $$ DECLARE n int:=private.node_region(); r int; t text; BEGIN
    FOR r IN 1..2 LOOP
        IF r=n THEN CONTINUE; END IF;
        FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='r'||r||'_data' LOOP
            EXECUTE format('DROP TABLE r%s_data.%I',r,t);
        END LOOP;
    END LOOP;
END $$;

ALTER TABLE global.projects ADD COLUMN actual_start date, ADD COLUMN actual_end date,
    ADD CHECK (actual_end IS NULL OR actual_start IS NOT NULL AND actual_end>=actual_start);
ALTER TABLE cat.competencies ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK(version>=0);
CREATE FUNCTION private.version_competency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.competency_id<>OLD.competency_id OR NEW.kind<>OLD.kind THEN
        RAISE EXCEPTION 'Идентификатор и вид компетенции неизменяемы' USING ERRCODE='23514';
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END $$;
CREATE TRIGGER version_competency BEFORE UPDATE ON cat.competencies
FOR EACH ROW EXECUTE FUNCTION private.version_competency();

-- Twelve full owner relations stay queryable via FDW. Only these three
-- reporting relations are published, with matching subscriber column names.
DO $$ DECLARE r int; n int:=private.node_region(); BEGIN
    FOR r IN 1..2 LOOP
        IF n NOT IN (0,r) THEN CONTINUE; END IF;
        EXECUTE format('CREATE TABLE r%s_data.project_reports (
            owner_region smallint NOT NULL CHECK(owner_region=%s), project_id uuid NOT NULL,
            project_name text NOT NULL, project_status text NOT NULL, planned_start date NOT NULL,
            planned_end date NOT NULL CHECK(planned_end>=planned_start), actual_start date,
            actual_end date CHECK(actual_end IS NULL OR actual_start IS NOT NULL AND actual_end>=actual_start),
            planned_hours numeric NOT NULL CHECK(planned_hours>=0),
            participants_count int NOT NULL CHECK(participants_count>=0),
            completed_count int NOT NULL CHECK(completed_count>=0), version bigint NOT NULL,
            updated_at timestamptz NOT NULL, PRIMARY KEY(owner_region,project_id))',r,r);
        IF n=0 THEN
            EXECUTE format('CREATE TABLE r%s_data.employees (owner_region smallint NOT NULL CHECK(owner_region=%s),
                employee_id uuid NOT NULL, nickname text NOT NULL, PRIMARY KEY(owner_region,employee_id))',r,r);
            EXECUTE format('CREATE TABLE r%s_data.assignments (owner_region smallint NOT NULL CHECK(owner_region=%s),
                assignment_id uuid NOT NULL, employee_id uuid NOT NULL, project_region smallint NOT NULL,
                project_id uuid NOT NULL, position_id uuid NOT NULL, date_from date NOT NULL, date_to date NOT NULL,
                hours_per_week numeric(4,1) NOT NULL, status text NOT NULL, updated_at timestamptz NOT NULL,
                PRIMARY KEY(owner_region,assignment_id))',r,r);
        ELSE
            EXECUTE format('ALTER TABLE r%s_data.project_reports ADD FOREIGN KEY(owner_region,project_id)
                            REFERENCES r%s_data.projects(owner_region,project_id) ON DELETE CASCADE',r,r);
            EXECUTE format('DROP PUBLICATION r%s_working',r);
            EXECUTE format('CREATE PUBLICATION r%s_analytics FOR TABLE
                r%s_data.employees(owner_region,employee_id,nickname),
                r%s_data.assignments(owner_region,assignment_id,employee_id,project_region,project_id,position_id,
                                      date_from,date_to,hours_per_week,status,updated_at),
                r%s_data.project_reports',r,r,r,r);
        END IF;
    END LOOP;
END $$;

CREATE FUNCTION private.stamp_project_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status='ACTIVE' AND NEW.actual_start IS NULL THEN NEW.actual_start:=current_date; END IF;
    IF NEW.status IN ('COMPLETED','CANCELLED') AND NEW.actual_start IS NOT NULL AND NEW.actual_end IS NULL THEN
        NEW.actual_end:=current_date;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION private.refresh_project_report(project uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE n smallint:=private.node_region(); p global.projects; weekdays int; hours numeric; people int; completed int;
BEGIN
    SELECT * INTO p FROM global.projects WHERE owner_region=n AND project_id=project FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT count(*) INTO weekdays FROM generate_series(p.date_from::timestamp,p.date_to::timestamp,'1 day') d
    WHERE extract(isodow FROM d)<6;
    SELECT coalesce(sum(hours_per_week),0)*weekdays/5 INTO hours FROM global.project_positions
    WHERE owner_region=n AND project_id=project;
    SELECT count(DISTINCT (i.employee_region,i.employee_id)) FILTER (WHERE i.assignment_status IN ('ACTIVE','CONFLICT','COMPLETED')),
           count(*) FILTER (WHERE i.assignment_status='COMPLETED')
    INTO people,completed FROM global.project_positions pos JOIN global.invitations i USING(owner_region,position_id)
    WHERE pos.owner_region=n AND pos.project_id=project;
    EXECUTE format('INSERT INTO r%s_data.project_reports AS card VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1,clock_timestamp())
        ON CONFLICT(owner_region,project_id) DO UPDATE SET
          (project_name,project_status,planned_start,planned_end,actual_start,actual_end,planned_hours,participants_count,completed_count)
          =(excluded.project_name,excluded.project_status,excluded.planned_start,excluded.planned_end,excluded.actual_start,
            excluded.actual_end,excluded.planned_hours,excluded.participants_count,excluded.completed_count),
          version=card.version+1, updated_at=clock_timestamp()',n)
    USING n,project,p.name,p.status,p.date_from,p.date_to,p.actual_start,p.actual_end,hours,people,completed;
END $$;
REVOKE ALL ON FUNCTION private.refresh_project_report(uuid) FROM PUBLIC;

CREATE FUNCTION private.changed_project_report() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE project uuid;
BEGIN
    IF TG_TABLE_NAME='invitations' THEN
        SELECT project_id INTO project FROM global.project_positions
        WHERE owner_region=NEW.owner_region AND position_id=NEW.position_id;
    ELSIF TG_OP='DELETE' THEN project:=OLD.project_id;
    ELSE project:=NEW.project_id;
    END IF;
    PERFORM private.refresh_project_report(project);
    RETURN NULL;
END $$;

DO $$ DECLARE n smallint:=private.node_region(); target text; p uuid; BEGIN
    target:=CASE WHEN n=0 THEN 'private.processed_commands' ELSE format('r%s_data.processed_commands',n) END;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT processed_commands_pkey, ADD PRIMARY KEY(owner_region,source_region,command_id)',target);
    IF n=0 THEN RETURN; END IF;
    EXECUTE format('CREATE TRIGGER project_dates BEFORE INSERT OR UPDATE ON r%s_data.projects FOR EACH ROW EXECUTE FUNCTION private.stamp_project_dates()',n);
    EXECUTE format('CREATE TRIGGER project_card AFTER INSERT OR UPDATE ON r%s_data.projects FOR EACH ROW EXECUTE FUNCTION private.changed_project_report()',n);
    EXECUTE format('CREATE TRIGGER position_card AFTER INSERT OR UPDATE OR DELETE ON r%s_data.project_positions FOR EACH ROW EXECUTE FUNCTION private.changed_project_report()',n);
    EXECUTE format('CREATE TRIGGER invitation_card AFTER INSERT OR UPDATE ON r%s_data.invitations FOR EACH ROW EXECUTE FUNCTION private.changed_project_report()',n);
    FOR p IN SELECT project_id FROM global.projects WHERE owner_region=n LOOP
        PERFORM private.refresh_project_report(p);
    END LOOP;
END $$;
-- Match the receipt lookup to the full idempotency key, including the source.
DO $$ DECLARE f text; BEGIN
    f:=pg_get_functiondef('global.mutate(text,jsonb)'::regprocedure);
    EXECUTE replace(f,'owner_region=n AND command_id=id','owner_region=n AND source_region=n AND command_id=id');
    f:=pg_get_functiondef('private.process_command()'::regprocedure);
    EXECUTE replace(f,'owner_region=NEW.owner_region AND command_id=NEW.command_id',
                     'owner_region=NEW.owner_region AND source_region=NEW.source_region AND command_id=NEW.command_id');
    f:=pg_get_functiondef('search.find_candidates(date,date,numeric,uuid[],integer,text,integer,text)'::regprocedure);
    EXECUTE replace(f,'count(*)=2','count(*)=1');
END $$;

SELECT private.node_region()=0 AS is_center \gset
\if :is_center
CREATE VIEW analytics.employees AS SELECT * FROM r1_data.employees UNION ALL SELECT * FROM r2_data.employees;
CREATE VIEW analytics.assignments AS SELECT * FROM r1_data.assignments UNION ALL SELECT * FROM r2_data.assignments;
CREATE VIEW analytics.project_reports AS SELECT * FROM r1_data.project_reports UNION ALL SELECT * FROM r2_data.project_reports;
CREATE VIEW analytics.project_participants AS
SELECT a.*,e.nickname,r.project_name,r.project_status
FROM analytics.assignments a
LEFT JOIN analytics.employees e USING(owner_region,employee_id)
LEFT JOIN analytics.project_reports r ON r.owner_region=a.project_region AND r.project_id=a.project_id;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO matcher_app;
\endif
