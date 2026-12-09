-- Description load of 9 Dec 2026 (owner approved the temporary `http` extension: «فعل الامتداد», 9 Dec 2026), as it was run on the live database.
-- WHAT IT DOES: one transaction; enables the `http` extension, reads the Emarati Scents PUBLIC `products.json` pages from the database itself, turns each product's
--   `body_html` into plain text with the SAME rule as lib/catalog-classify.js `htmlToText` (a SQL port, pg_temp.h2t), and writes it as the store's own description:
--     (1) products.official_description of the LISTED perfumes that have none, through private.catalog_apply_content (which never overwrites another store's text);
--     (2) catalog_waiting_items.description of the WAITING items that have none (it is applied by itself when the item is released, line 264 of the
--         20261128205113_catalog_store_content migration);
--   then DROPS the extension again (it is temporary), all in the same transaction.
-- CHECKED BEFORE IT WAS RUN: the port reproduces, byte for byte, 500 of the 514 descriptions the 6 Dec load stored (the 14 others were stored when the store's
--   text was shorter or came from the other page of a two-page product), so the text is the one the door would have produced.
-- GUARDS: it raises (and so rolls everything back) if the feed has fewer than 1000 products (feed_incomplete), if a price / stock / availability fingerprint of
--   store_products changes (PRICES_OR_STOCK_CHANGED), or if the number of rows written differs from the numbers measured in the dry run (COUNT_MISMATCH).
-- NOT LOADED, ON PURPOSE: products that are no longer in the store's live feed (29 listed perfumes, 49 waiting items on 9 Dec): the store does not describe them
--   any more, and what to do with them is the first real sync's decision (owner, 9 Dec 2026), not ours.
-- TO RUN IT AGAIN: set v_dry := true first (the exception prints the numbers and rolls everything back), then set it false.
create extension if not exists http with schema extensions;

create function pg_temp.h2t(h text) returns text language plpgsql as $f$
declare
  t text := coalesce(h, '');
  m text[];
  n int;
  res text[] := '{}';
  i int := 0;
  arr text[];
begin
  t := regexp_replace(t, '<\s*(script|style)\y[^>]*>.*?<\s*/\s*\1\s*>', '', 'gi');
  t := regexp_replace(t, '<\s*br\y[^>]*>', E'\n', 'gi');
  t := regexp_replace(t, '</?\s*(ul|ol)\y[^>]*>', E'\n', 'gi');
  t := regexp_replace(t, '<\s*/\s*(p|div|li|h[1-6]|tr|table)\s*>', E'\n', 'gi');
  t := regexp_replace(t, '<\s*li\y[^>]*>', '• ', 'gi');
  t := regexp_replace(t, '<[^>]+>', '', 'g');
  t := replace(t, '&nbsp;', ' ');
  t := replace(t, '&amp;', '&');
  t := replace(t, '&lt;', '<');
  t := replace(t, '&gt;', '>');
  t := replace(t, '&quot;', '"');
  t := regexp_replace(t, '&#0?39;', '''', 'g');
  loop
    m := regexp_match(t, '&#(\d+);');
    exit when m is null;
    n := m[1]::int;
    t := replace(t, '&#' || m[1] || ';', case when n between 1 and 1114111 and n not between 55296 and 57343 then chr(n) else '' end);
  end loop;
  t := replace(t, chr(160), ' ');
  arr := string_to_array(t, E'\n');
  for i in 1 .. coalesce(array_length(arr, 1), 0) loop
    arr[i] := btrim(regexp_replace(arr[i], '[ \t\r\f\v]+', ' ', 'g'));
  end loop;
  for i in 1 .. coalesce(array_length(arr, 1), 0) loop
    if arr[i] <> '' or (i > 1 and arr[i-1] <> '') then
      res := res || arr[i];
    end if;
  end loop;
  return btrim(array_to_string(res, E'\n'), E' \n\t\r');
end
$f$;

do $load$
declare
  v_dry boolean := true;
  v_expect_listed int := 36;
  v_expect_waiting int := 352;
  r record;
  resp extensions.http_response;
  j jsonb;
  pg int;
  v_text text;
  v_feed int;
  v_listed int := 0;
  v_waiting int := 0;
  v_before text;
  v_after text;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '60');
  create temp table feed(handle text primary key, body text) on commit drop;
  for pg in 1 .. 20 loop
    resp := extensions.http_get('https://emaratiscents.com/products.json?limit=250&page=' || pg);
    if resp.status <> 200 then raise exception 'FEED_HTTP_STATUS % on page %', resp.status, pg; end if;
    j := resp.content::jsonb -> 'products';
    exit when j is null or jsonb_array_length(j) = 0;
    insert into feed select p ->> 'handle', p ->> 'body_html' from jsonb_array_elements(j) p on conflict do nothing;
  end loop;
  select count(*) into v_feed from feed;
  if v_feed < 1000 then raise exception 'feed_incomplete %', v_feed; end if;

  select md5(string_agg(id::text || price::text || coalesce(stock_quantity::text, '-') || is_available::text, ',' order by id)) into v_before from public.store_products;

  for r in
    select distinct on (pr.id) pr.id as product_id, sp.store_id, sp.data_source, f.body
      from public.store_products sp
      join public.stores s on s.id = sp.store_id and s.slug = 'emarati-scents'
      join public.product_sizes ps on ps.id = sp.product_size_id
      join public.products pr on pr.id = ps.product_id
      join feed f on f.handle = regexp_replace(sp.product_url, '^.*/products/([^/?#]+).*$', '\1')
     where sp.is_available and nullif(btrim(coalesce(pr.official_description, '')), '') is null
     order by pr.id, sp.product_url
  loop
    v_text := left(pg_temp.h2t(r.body), 20000);
    if v_text <> '' then
      perform private.catalog_apply_content(r.store_id, r.product_id, r.data_source, null, v_text, null, null);
      v_listed := v_listed + 1;
    end if;
  end loop;

  update public.catalog_waiting_items w
     set description = left(pg_temp.h2t(f.body), 20000)
    from feed f
   where w.status = 'waiting'
     and nullif(btrim(coalesce(w.description, '')), '') is null
     and f.handle = regexp_replace(w.product_url, '^.*/products/([^/?#]+).*$', '\1')
     and nullif(pg_temp.h2t(f.body), '') is not null;
  get diagnostics v_waiting = row_count;

  select md5(string_agg(id::text || price::text || coalesce(stock_quantity::text, '-') || is_available::text, ',' order by id)) into v_after from public.store_products;
  if v_before is distinct from v_after then raise exception 'PRICES_OR_STOCK_CHANGED'; end if;
  if v_listed <> v_expect_listed or v_waiting <> v_expect_waiting then
    raise exception 'COUNT_MISMATCH listed=% (expected %) waiting=% (expected %)', v_listed, v_expect_listed, v_waiting, v_expect_waiting;
  end if;

  drop extension http;

  if v_dry then
    raise exception 'DRY_RUN_REPORT feed=% listed=% waiting=%', v_feed, v_listed, v_waiting;
  end if;
end
$load$;
