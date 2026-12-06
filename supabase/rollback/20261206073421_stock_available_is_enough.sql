-- Rollback of 20261206073421_stock_available_is_enough: "stock > 0 is required" again.
-- Rows that carry no count (NULL) cannot stay: the old rule would not sell them, and the old door could not have written them. The trial catalog gets the
-- placeholder it had before (10 while available, 0 otherwise); any other row without a count becomes 0 (not for sale until its store sends a count).
create function pg_temp.patch_fn(p_sig text, p_old text, p_new text) returns void language plpgsql as $f$
declare v_def text; v_n integer;
begin
  v_def := pg_get_functiondef(p_sig::regprocedure);
  v_n := (length(v_def) - length(replace(v_def, p_old, ''))) / greatest(length(p_old), 1);
  if v_n <> 1 then raise exception 'patch_fn: % match(es) of [%] in %', v_n, p_old, p_sig; end if;
  execute replace(v_def, p_old, p_new);
end $f$;

update public.store_products set stock_quantity = case when is_available then 10 else 0 end where data_source = 'trial_catalog' and stock_quantity is null;
update public.store_bundles set stock_quantity = case when is_available then 10 else 0 end where data_source = 'trial_catalog' and stock_quantity is null;
update public.store_products set stock_quantity = 0 where stock_quantity is null and is_coming_soon is not true;
update public.store_bundles set stock_quantity = 0 where stock_quantity is null;
update public.catalog_waiting_items set stock_quantity = 0 where stock_quantity is null;

alter policy public_read on public.store_products
  using (is_available and (stock_quantity > 0) and sync_status = 'synced' and private.store_is_active(store_id));

select pg_temp.patch_fn('public.place_store_order(jsonb)',
  'if not r.is_available or (r.stock_quantity is not null and (r.stock_quantity <= 0 or r.stock_quantity < r.quantity)) then',
  'if not r.is_available or r.stock_quantity is null or r.stock_quantity <= 0 or r.stock_quantity < r.quantity then');
select pg_temp.patch_fn('private.order_item_price()', '(is_available and (stock_quantity is null or stock_quantity > 0))', '(is_available and stock_quantity > 0)');
select pg_temp.patch_fn('private.size_is_available(uuid)', 'and (sp.stock_quantity is null or sp.stock_quantity > 0) and sp.sync_status', 'and sp.stock_quantity > 0 and sp.sync_status');
select pg_temp.patch_fn('private.product_is_available(uuid)', 'and (sp.stock_quantity is null or sp.stock_quantity > 0) and sp.sync_status', 'and sp.stock_quantity > 0 and sp.sync_status');
select pg_temp.patch_fn('private.fn_catalog_eligible_bundle_offers()', 'AND (sb.stock_quantity IS NULL OR sb.stock_quantity > 0)', 'AND sb.stock_quantity > 0');
select pg_temp.patch_fn('private.fn_catalog_eligible_offers()', 'AND (sp.stock_quantity IS NULL OR sp.stock_quantity > 0)', 'AND sp.stock_quantity IS NOT NULL
    AND sp.stock_quantity > 0');
select pg_temp.patch_fn('private.catalog_bundle_problem(jsonb)',
  $o$if coalesce(jsonb_typeof(p -> 'stock_quantity'), 'null') = 'null' then if coalesce(jsonb_typeof(p -> 'available'), 'null') = 'null' then return 'stock_invalid'; end if; elsif jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$o$,
  $n$if jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$n$);
select pg_temp.patch_fn('private.catalog_item_problem(jsonb)',
  $o$if coalesce(jsonb_typeof(p -> 'stock_quantity'), 'null') = 'null' then if coalesce(jsonb_typeof(p -> 'available'), 'null') = 'null' then return 'stock_invalid'; end if; elsif jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$o$,
  $n$if jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$n$);

alter table public.catalog_waiting_items alter column stock_quantity set not null;
alter table public.store_bundles alter column stock_quantity set not null;
