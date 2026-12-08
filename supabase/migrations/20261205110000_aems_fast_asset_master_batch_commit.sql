create or replace function public.aems_commit_asset_master_batch(p_batch_id uuid,p_actor_id uuid,p_idempotency_key text default null)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
 v_batch public.import_batches%rowtype;
 v_actor public.profiles%rowtype;
 v_inserted integer:=0;
 v_skipped integer:=0;
 v_failed integer:=0;
 v_now timestamptz:=now();
begin
 select * into v_actor from public.profiles where id=p_actor_id and is_active=true;
 if not found or v_actor.role::text not in ('ADMIN','ACCOUNTING') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 select * into v_batch from public.import_batches where id=p_batch_id for update;
 if not found then raise exception 'Batch import tidak ditemukan' using errcode='P0002'; end if;
 if v_batch.uploaded_by<>p_actor_id and v_actor.role::text<>'ADMIN' then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if v_batch.import_type<>'ASSET_MASTER' or v_batch.commit_mode<>'PARTIAL' then raise exception 'Jenis batch tidak didukung' using errcode='22023'; end if;
 if v_batch.status in ('COMPLETED','COMPLETED_WITH_ERRORS') then return to_jsonb(v_batch); end if;
 if v_batch.status not in ('READY','READY_FOR_REVIEW') then raise exception 'Batch tidak siap commit: %',v_batch.status using errcode='55000'; end if;
 if exists(select 1 from public.import_rows r where r.batch_id=p_batch_id and r.validation_status='VALID' and r.match_status='DUPLICATE_DIFF' and coalesce(r.action,'SKIP')<>'SKIP') then
   raise exception 'Keputusan Replace harus diproses melalui alur standar' using errcode='22023';
 end if;
 if exists(select 1 from public.import_rows r where r.batch_id=p_batch_id and r.validation_status='INVALID') then raise exception 'Batch memiliki baris tidak valid' using errcode='22023'; end if;
 update public.import_batches set status='COMMITTING',idempotency_key=coalesce(p_idempotency_key,idempotency_key) where id=p_batch_id;
 if exists(select 1 from public.import_rows r left join public.locations l on l.id=nullif(r.mapped_data->>'location_id','')::uuid
   where r.batch_id=p_batch_id and r.validation_status='VALID' and nullif(r.mapped_data->>'location_id','') is not null and (l.id is null or l.is_active is distinct from true)) then
   raise exception 'Lokasi aset tidak aktif atau tidak ditemukan' using errcode='23503';
 end if;
 if exists(select 1 from public.import_rows r left join public.asset_categories c on c.id=nullif(r.mapped_data->>'asset_category_id','')::uuid
   where r.batch_id=p_batch_id and r.validation_status='VALID' and nullif(r.mapped_data->>'asset_category_id','') is not null and (c.id is null or c.is_active is distinct from true)) then
   raise exception 'Kategori aset tidak aktif atau tidak ditemukan' using errcode='23503';
 end if;
 with normalized as (
  select r.id import_row_id,r.mapped_data m,coalesce(nullif(btrim(r.mapped_data->>'company_code'),''),'MAIN') company_code,
   regexp_replace(upper(btrim(coalesce(r.mapped_data->>'sap_asset_no',''))),'[[:space:]​-‏﻿]','','g') asset_key_norm,
   case when regexp_replace(upper(btrim(coalesce(r.mapped_data->>'sap_sub_no','0'))),'[[:space:]​-‏﻿]','','g') ~ '^0+$' then '0000'
    else regexp_replace(upper(btrim(coalesce(r.mapped_data->>'sap_sub_no','0000'))),'[[:space:]​-‏﻿]','','g') end sub_no
  from public.import_rows r where r.batch_id=p_batch_id and r.validation_status='VALID' and r.match_status='NEW'
   and coalesce(r.result_status,'') not in ('INSERTED','REPLACED','SKIPPED','PENDING_APPROVAL')
 ), candidates as (select * from normalized where asset_key_norm<>'' and nullif(btrim(m->>'name'),'') is not null),
 inserted as (
  insert into public.assets(company_code,sap_asset_no,sap_sub_no,name,description,asset_category_id,location_id,cost_center,
   acquisition_date,acquisition_value,currency,serial_no,attributes,status,source_type,source_batch_id,row_version,created_by,updated_by)
  select c.company_code,btrim(c.m->>'sap_asset_no'),c.sub_no,btrim(c.m->>'name'),nullif(c.m->>'description',''),
   nullif(c.m->>'asset_category_id','')::uuid,nullif(c.m->>'location_id','')::uuid,nullif(c.m->>'cost_center',''),
   coalesce(nullif(c.m->>'acquisition_date',''),nullif(c.m->>'capitalized_on',''))::date,nullif(c.m->>'acquisition_value','')::numeric,
   coalesce(nullif(upper(btrim(c.m->>'currency')),''),'IDR'),nullif(btrim(c.m->>'serial_no'),''),
   coalesce(c.m->'attributes','{}'::jsonb),coalesce(nullif(c.m->>'status',''),'ACTIVE'),'EXCEL',p_batch_id,1,p_actor_id,p_actor_id
  from candidates c on conflict(company_code,asset_key_norm,sap_sub_no) do nothing
  returning company_code,sap_asset_no,sap_sub_no as sub_no
 ), marked as (
  update public.import_rows r set result_status='INSERTED',result_message='Berhasil ditambahkan'
  from candidates c join inserted i on i.company_code=c.company_code and i.sap_asset_no=btrim(c.m->>'sap_asset_no') and i.sub_no=c.sub_no where r.id=c.import_row_id returning r.id
 ) select count(*) into v_inserted from marked;
 update public.import_rows r set result_status='FAILED',result_message='Nomor aset sudah terdaftar atau data wajib tidak lengkap'
  where r.batch_id=p_batch_id and r.validation_status='VALID' and r.match_status='NEW'
   and coalesce(r.result_status,'') not in ('INSERTED','REPLACED','SKIPPED','PENDING_APPROVAL');
 get diagnostics v_failed=row_count;
 update public.import_rows r set result_status='SKIPPED',result_message='Dilewati (Skip)'
  where r.batch_id=p_batch_id and r.validation_status='VALID' and (r.action='SKIP' or r.match_status='IDENTICAL')
   and coalesce(r.result_status,'') not in ('INSERTED','REPLACED','SKIPPED','PENDING_APPROVAL');
 get diagnostics v_skipped=row_count;
 insert into public.audit_logs(occurred_at,actor_id,actor_role,actor_name,entity_type,entity_id,entity_code,action,old_values,new_values,changed_fields,request_id,ip_address,user_agent,import_batch_id)
 select v_now,p_actor_id,v_actor.role::text,v_actor.full_name,'ASSET',a.id,a.sap_asset_no,'CREATE',null,
  jsonb_build_object('sap_asset_no',a.sap_asset_no,'name',a.name,'status',a.status,'acquisition_value',a.acquisition_value),
  array['sap_asset_no','name','status','acquisition_value'],gen_random_uuid()::text,'127.0.0.1','AEMS-Server/1.0',p_batch_id
 from public.assets a where a.source_batch_id=p_batch_id and a.created_by=p_actor_id and a.created_at>=v_now;
 insert into public.audit_logs(occurred_at,actor_id,actor_role,actor_name,entity_type,entity_id,entity_code,action,old_values,new_values,changed_fields,request_id,ip_address,user_agent,import_batch_id)
 values(v_now,p_actor_id,v_actor.role::text,v_actor.full_name,'IMPORT_BATCH',p_batch_id,v_batch.file_name,'COMMIT_IMPORT',null,
  jsonb_build_object('import_type',v_batch.import_type,'inserted',v_inserted,'replaced',0,'skipped',v_skipped,'failed',v_failed),
  array['status'],gen_random_uuid()::text,'127.0.0.1','AEMS-Server/1.0',p_batch_id);
 update public.import_batches set inserted_count=v_inserted,replaced_count=0,skipped_count=v_skipped,failed_count=v_failed,finished_at=v_now,
  status=case when v_failed>0 then 'COMPLETED_WITH_ERRORS' else 'COMPLETED' end where id=p_batch_id returning * into v_batch;
 return to_jsonb(v_batch);
end;
$$;
revoke all on function public.aems_commit_asset_master_batch(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.aems_commit_asset_master_batch(uuid,uuid,text) to service_role;
