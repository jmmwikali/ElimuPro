import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const apply=process.argv.includes('--apply');
const sourceRoot=resolve(process.env.ZEROQ_UPLOAD_DIR||'backend/instance/zeroq_uploads');
const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY,bucket=process.env.ZEROQ_STORAGE_BUCKET||'zeroq-documents';
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required for migration inventory');
if(!url||!key)throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:/supabase\.(co|com)/i.test(process.env.DATABASE_URL)?{rejectUnauthorized:true}:undefined,max:2});
const storage=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}}).storage.from(bucket);
const client=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
const sha=b=>createHash('sha256').update(b).digest('hex');
let errors=0, transferred=0, already=0, missing=0;
try{
 const bucketInfo=await client.storage.getBucket(bucket);
 if(bucketInfo.error)throw new Error(`Supabase bucket is unavailable: ${bucketInfo.error.message}`);
 if(bucketInfo.data?.public!==false)throw new Error('ZeroQ document migration requires a private Supabase bucket');
 const {rows}=await pool.query(`SELECT id,storage_key,sha256,size_bytes,content_type FROM application_documents WHERE storage_key IS NOT NULL ORDER BY id`);
 console.log(`${apply?'APPLY':'DRY RUN'}: ${rows.length} document records; source=${sourceRoot}; bucket=${bucket}`);
 for(const row of rows){
  if(!/^[0-9a-f]{48}\.(pdf|jpg|png|webp)$/.test(row.storage_key)){console.error(`INVALID KEY document=${row.id}`);errors++;continue;}
  let bytes;try{bytes=await readFile(join(sourceRoot,row.storage_key));}catch(e){if(e.code==='ENOENT'){console.error(`MISSING SOURCE document=${row.id} key=${row.storage_key}`);missing++;continue;}throw e;}
  const localHash=sha(bytes);if((row.sha256&&localHash!==row.sha256)||(row.size_bytes!==null&&bytes.length!==row.size_bytes)){console.error(`SOURCE METADATA MISMATCH document=${row.id} bytes=${bytes.length} sha256=${localHash}`);errors++;continue;}
  const existing=await storage.download(row.storage_key);
  if(existing.error&&existing.error.statusCode&&existing.error.statusCode!=='404'&&existing.error.statusCode!==404){console.error(`REMOTE READ FAILED document=${row.id}: ${existing.error.message}`);errors++;continue;}
  if(!existing.error&&existing.data){const remote=Buffer.from(await existing.data.arrayBuffer());if(sha(remote)!==localHash||remote.length!==bytes.length){console.error(`REMOTE CONFLICT document=${row.id} key=${row.storage_key}`);errors++;continue;}console.log(`VERIFIED EXISTING document=${row.id}`);already++;continue;}
  if(!apply){console.log(`READY document=${row.id} key=${row.storage_key} bytes=${bytes.length} sha256=${localHash}`);continue;}
  const put=await storage.upload(row.storage_key,bytes,{contentType:row.content_type||'application/octet-stream',upsert:false,cacheControl:'0'});
  if(put.error){console.error(`UPLOAD FAILED document=${row.id}: ${put.error.message}`);errors++;continue;}
  const verify=await storage.download(row.storage_key);if(verify.error||!verify.data){console.error(`VERIFY FAILED document=${row.id}: ${verify.error?.message||'empty download'}`);errors++;continue;}
  const remote=Buffer.from(await verify.data.arrayBuffer());if(sha(remote)!==localHash||remote.length!==bytes.length){console.error(`VERIFY MISMATCH document=${row.id}`);errors++;continue;}
  console.log(`TRANSFERRED AND VERIFIED document=${row.id} bytes=${bytes.length}`);transferred++;
 }
 console.log(JSON.stringify({documents:rows.length,transferred,already_verified:already,missing_sources:missing,errors,source_preserved:true}));
 if(errors||missing)process.exitCode=2;
}finally{await pool.end();}
