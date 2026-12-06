-- "Available" is enough: a store need not tell the platform HOW MANY bottles it has (owner, 6 Dec 2026: «لا يشترط المتاجر تعطينا رصيد المخزون
-- ويكفى إفادته بمتاح»; the platform works on what the store makes available, with nothing added by us — the placeholder stock of 10 that the trial
-- catalog carried was ours, not the store's).
--
-- The rule, in one line:  stock_quantity IS NULL = the store did not report a count. With is_available = true that is "available": the item is on sale,
-- nothing limits the quantity on the platform's side (the store reviews every order and answers for what it really has). A reported count still
-- works exactly as before (0 or less = not for sale; an order above it is refused).
--
-- What changes:
--   * the door (catalog_item_problem / catalog_bundle_problem): stock_quantity is optional when `available` is stated; one of them is required (a wrong type of
--     `available` is still refused by its own check, available_invalid);
--   * store_bundles.stock_quantity and catalog_waiting_items.stock_quantity accept NULL (store_products already did);
--   * every place that asked for "stock > 0" now asks for "no count, or a count above 0": the offers that are for sale (fn_catalog_eligible_offers and its bundle twin),
--     product_is_available / size_is_available, the public read policy of store_products, order_item_price, and place_store_order;
--   * the trial catalog's own placeholder numbers (10 / 0) are removed: they were never the store's.
-- Each function is patched in place by exact text (one match or the migration stops), so whatever else another change put in them is kept.

create function pg_temp.patch_fn(p_sig text, p_old text, p_new text) returns void language plpgsql as $f$
declare v_def text; v_n integer;
begin
  v_def := pg_get_functiondef(p_sig::regprocedure);
  v_n := (length(v_def) - length(replace(v_def, p_old, ''))) / greatest(length(p_old), 1);
  if v_n <> 1 then raise exception 'patch_fn: % match(es) of [%] in %', v_n, p_old, p_sig; end if;
  execute replace(v_def, p_old, p_new);
end $f$;

alter table public.store_bundles alter column stock_quantity drop not null;
alter table public.catalog_waiting_items alter column stock_quantity drop not null;

-- 1. the door: a count OR an availability statement
select pg_temp.patch_fn('private.catalog_item_problem(jsonb)',
  $o$if jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$o$,
  $n$if coalesce(jsonb_typeof(p -> 'stock_quantity'), 'null') = 'null' then if coalesce(jsonb_typeof(p -> 'available'), 'null') = 'null' then return 'stock_invalid'; end if; elsif jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$n$);
select pg_temp.patch_fn('private.catalog_bundle_problem(jsonb)',
  $o$if jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$o$,
  $n$if coalesce(jsonb_typeof(p -> 'stock_quantity'), 'null') = 'null' then if coalesce(jsonb_typeof(p -> 'available'), 'null') = 'null' then return 'stock_invalid'; end if; elsif jsonb_typeof(p -> 'stock_quantity') is distinct from 'number' then return 'stock_invalid'; end if;$n$);

-- 2. what is for sale
select pg_temp.patch_fn('private.fn_catalog_eligible_offers()', 'AND sp.stock_quantity > 0', 'AND (sp.stock_quantity IS NULL OR sp.stock_quantity > 0)');
select pg_temp.patch_fn('private.fn_catalog_eligible_offers()', 'AND sp.stock_quantity IS NOT NULL', '');
select pg_temp.patch_fn('private.fn_catalog_eligible_bundle_offers()', 'AND sb.stock_quantity > 0', 'AND (sb.stock_quantity IS NULL OR sb.stock_quantity > 0)');
select pg_temp.patch_fn('private.product_is_available(uuid)', 'and sp.stock_quantity > 0 and sp.sync_status', 'and (sp.stock_quantity is null or sp.stock_quantity > 0) and sp.sync_status');
select pg_temp.patch_fn('private.size_is_available(uuid)', 'and sp.stock_quantity > 0 and sp.sync_status', 'and (sp.stock_quantity is null or sp.stock_quantity > 0) and sp.sync_status');
select pg_temp.patch_fn('private.order_item_price()', '(is_available and stock_quantity > 0)', '(is_available and (stock_quantity is null or stock_quantity > 0))');

-- 3. the order: a store that reports no count is never refused for stock by the platform (it answers for what it has when it reviews the order)
select pg_temp.patch_fn('public.place_store_order(jsonb)',
  'if not r.is_available or r.stock_quantity is null or r.stock_quantity <= 0 or r.stock_quantity < r.quantity then',
  'if not r.is_available or (r.stock_quantity is not null and (r.stock_quantity <= 0 or r.stock_quantity < r.quantity)) then');

-- 4. the public read of an offered store product
alter policy public_read on public.store_products
  using (is_available and (stock_quantity is null or stock_quantity > 0) and sync_status = 'synced' and private.store_is_active(store_id));

-- 5. the trial catalog's placeholders were ours (10 while available, 0 otherwise): the stores' pages say only whether a size is available
update public.store_products set stock_quantity = null where data_source = 'trial_catalog';
update public.store_bundles set stock_quantity = null where data_source = 'trial_catalog';
