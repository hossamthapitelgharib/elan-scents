BEGIN;

ALTER VIEW public.catalog_coming_soon_announcements SET (security_invoker = true);
ALTER VIEW public.catalog_eligible_offers SET (security_invoker = true);
ALTER VIEW public.catalog_platform_offers SET (security_invoker = true);
ALTER VIEW public.catalog_global_offers SET (security_invoker = true);

DO $$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'catalog_coming_soon_announcements',
    'catalog_eligible_offers',
    'catalog_platform_offers',
    'catalog_global_offers'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = view_name
        AND c.relkind = 'v'
        AND 'security_invoker=true' = ANY (c.reloptions)
    ) THEN
      RAISE EXCEPTION 'security_invoker is not enabled for public.%', view_name;
    END IF;

    IF NOT has_table_privilege('anon', 'public.' || view_name, 'SELECT')
       OR NOT has_table_privilege('authenticated', 'public.' || view_name, 'SELECT') THEN
      RAISE EXCEPTION 'SELECT grants are missing for public.%', view_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = view_name
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND a.attname IN ('commission_rate', 'priority_rank')
    ) THEN
      RAISE EXCEPTION 'internal ranking or commission fields are exposed by public.%', view_name;
    END IF;
  END LOOP;
END;
$$;

SET LOCAL ROLE anon;
SELECT count(*) FROM public.catalog_coming_soon_announcements;
SELECT count(*) FROM public.catalog_eligible_offers;
SELECT count(*) FROM public.catalog_platform_offers;
SELECT count(*) FROM public.catalog_global_offers;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT count(*) FROM public.catalog_coming_soon_announcements;
SELECT count(*) FROM public.catalog_eligible_offers;
SELECT count(*) FROM public.catalog_platform_offers;
SELECT count(*) FROM public.catalog_global_offers;
RESET ROLE;

ROLLBACK;
