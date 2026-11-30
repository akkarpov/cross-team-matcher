-- Bulk-read each requested region once. Do not execute a remote lookup for
-- every employee, competency or day in the candidate set.
CREATE OR REPLACE FUNCTION search.find_candidates(first_day date,last_day date,requested_hours numeric,
    required_competencies uuid[],minimum_experience integer,region_mode text,page_number integer DEFAULT 1,
    query_text text DEFAULT '') RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,private AS $$
DECLARE own smallint:=private.node_region(); output jsonb;
BEGIN
    PERFORM private.assert_role('MANAGER');
    IF region_mode NOT IN ('OWN_FIRST','OWN_ONLY','ALL') OR NOT private.valid_dates(first_day,last_day)
        OR requested_hours NOT BETWEEN 0.5 AND 40 OR mod(requested_hours,0.5)<>0 OR minimum_experience<0 OR page_number<1 THEN
        RAISE EXCEPTION 'Некорректные параметры поиска' USING ERRCODE='22023';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_subscription s WHERE s.subname='from_c' AND s.subenabled
        AND NOT EXISTS (SELECT FROM pg_subscription_rel r WHERE r.srsubid=s.oid AND r.srsubstate<>'r')) THEN
        RETURN jsonb_build_object('items','[]'::jsonb,'total',0,'page',page_number,'page_size',25,'mode',region_mode,'own_region',own,'initial_sync_pending',true);
    END IF;
    WITH skills AS MATERIALIZED (
        SELECT ec.owner_region,ec.employee_id,array_agg(c.competency_id) AS ids,
            jsonb_agg(jsonb_build_object('competency_id',c.competency_id,'name',c.name,'kind',c.kind) ORDER BY c.name) AS competencies
        FROM global.employee_competencies ec JOIN cat.competencies c USING(competency_id)
        WHERE c.active AND (region_mode<>'OWN_ONLY' OR ec.owner_region=own) GROUP BY ec.owner_region,ec.employee_id
    ), profiles AS MATERIALIZED (
        SELECT e.*,coalesce(s.competencies,'[]'::jsonb) AS competencies FROM search.employee_profiles e
        LEFT JOIN skills s USING(owner_region,employee_id)
        WHERE (region_mode<>'OWN_ONLY' OR e.owner_region=own) AND e.active AND e.experience_months>=minimum_experience
          AND (coalesce(query_text,'')='' OR e.nickname ILIKE '%'||query_text||'%')
          AND coalesce(s.ids,'{}'::uuid[]) @> coalesce(required_competencies,'{}'::uuid[])
    ), days AS MATERIALIZED (
        SELECT day::date AS d FROM generate_series(first_day::timestamp,last_day::timestamp,'1 day') day WHERE extract(isodow FROM day)<6
    ), load AS MATERIALIZED (
        SELECT a.owner_region,a.employee_id,d,sum(a.hours_per_week) AS booked FROM global.assignments a
        JOIN days ON d BETWEEN a.date_from AND a.date_to WHERE a.status IN ('ACTIVE','CONFLICT')
        AND (region_mode<>'OWN_ONLY' OR a.owner_region=own) GROUP BY a.owner_region,a.employee_id,d
    ), absences AS MATERIALIZED (
        SELECT DISTINCT u.owner_region,u.employee_id,d FROM global.unavailability_periods u JOIN days ON d BETWEEN u.date_from AND u.date_to
        WHERE u.active AND (region_mode<>'OWN_ONLY' OR u.owner_region=own)
    ), budgets AS MATERIALIZED (
        SELECT c.owner_region,c.employee_id,d,c.hours_per_week FROM global.capacity_periods c JOIN days ON d BETWEEN c.date_from AND c.date_to
        WHERE region_mode<>'OWN_ONLY' OR c.owner_region=own
    ), available AS (
        SELECT b.owner_region,b.employee_id,min(b.hours_per_week-coalesce(l.booked,0)) AS available_hours_per_week
        FROM budgets b LEFT JOIN load l USING(owner_region,employee_id,d) LEFT JOIN absences u USING(owner_region,employee_id,d)
        WHERE u.d IS NULL GROUP BY b.owner_region,b.employee_id
        HAVING count(*)=(SELECT count(*) FROM days) AND min(b.hours_per_week-coalesce(l.booked,0))>=requested_hours
    ), qualified AS MATERIALIZED (
        SELECT p.*,a.available_hours_per_week,CASE WHEN region_mode='OWN_FIRST' AND p.owner_region=own THEN 0 ELSE 1 END AS region_rank
        FROM profiles p JOIN available a USING(owner_region,employee_id)
    ), paged AS (
        SELECT * FROM qualified ORDER BY region_rank,available_hours_per_week DESC,experience_months DESC,owner_region,employee_id
        LIMIT 25 OFFSET (page_number-1)*25
    )
    SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY region_rank,available_hours_per_week DESC,experience_months DESC,owner_region,employee_id) FROM paged p),'[]'),
        'total',(SELECT count(*) FROM qualified),'page',page_number,'page_size',25,'mode',region_mode,'own_region',own,'initial_sync_pending',false) INTO output;
    RETURN output;
END $$;

SELECT private.node_region()=0 AS is_center \gset
\if :is_center
CREATE VIEW analytics.regional_summary AS
SELECT r.region_id,r.name,(SELECT count(*) FROM analytics.employees e WHERE e.owner_region=r.region_id) AS employees,
    (SELECT count(*) FROM analytics.assignments a WHERE a.owner_region=r.region_id AND status IN ('ACTIVE','CONFLICT')) AS active_assignments,
    (SELECT coalesce(sum(planned_hours),0) FROM analytics.project_reports p WHERE p.owner_region=r.region_id) AS planned_hours
FROM cat.regions r WHERE r.region_id IN (1,2);
GRANT SELECT ON analytics.regional_summary TO matcher_app;
\endif
