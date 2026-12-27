-- Rollback of the description translation queue (20261227165117_description_translation_queue): removes the trigger, the three public functions, the helper functions and the two tables.
-- Nothing else depends on them (the Worker's Cron simply finds no queue and does nothing). The translations already in the Workers KV cache are not touched, and no perfume text changes.
-- The queue's rows are lost (they are rebuilt by the first-fill insert of the migration if it is applied again).
drop trigger if exists products_queue_description_translation on public.products;
drop function if exists public.claim_description_translations(integer);
drop function if exists public.finish_description_translation(uuid, text, integer);
drop function if exists public.description_translation_status();
drop function if exists private.description_translation_enqueue();
drop function if exists private.description_has_text(text);
drop function if exists private.description_translation_attempts();
drop function if exists private.description_translation_daily_cap();
drop table if exists public.description_translation_queue;
drop table if exists public.description_translation_control;
