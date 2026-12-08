-- The PostgREST authenticator role has an 8s statement_timeout.
-- Large asset-master imports must run within the bounded server-side commit.
ALTER FUNCTION public.aems_commit_asset_master_batch(uuid, uuid, text)
  SET statement_timeout = '50s';
