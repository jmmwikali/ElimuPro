import { createClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';

let storageClient;
let adminClient;
let privateBucketCheck;
export function zeroqStorage() {
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    const error = new Error('Supabase Storage is not configured'); error.status = 503; throw error;
  }
  storageClient ||= createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  }).storage.from(env.zeroqBucket);
  return storageClient;
}

async function assertPrivateBucket() {
  privateBucketCheck ||= (async () => {
    adminClient ||= createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const bucket = await adminClient.storage.getBucket(env.zeroqBucket);
    if (bucket.error) throw new Error(`Supabase Storage bucket is unavailable: ${bucket.error.message}`);
    if (bucket.data?.public !== false) throw new Error('ZeroQ documents require a private Supabase Storage bucket');
    return true;
  })().catch((error) => {
    // A transient Storage API failure must not permanently poison this warm
    // serverless instance; allow the next request to re-check the bucket.
    privateBucketCheck = null;
    throw error;
  });
  return privateBucketCheck;
}

export async function uploadZeroqFile(key, bytes, contentType) {
  await assertPrivateBucket();
  const { error } = await zeroqStorage().upload(key, bytes, { contentType, upsert: false, cacheControl: '0' });
  if (error) throw new Error(`Supabase Storage upload failed: ${error.message}`);
}

export async function downloadZeroqFile(key) {
  await assertPrivateBucket();
  const { data, error } = await zeroqStorage().download(key);
  if (error) throw new Error(`Supabase Storage retrieval failed: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}

export async function removeZeroqFile(key) {
  await assertPrivateBucket();
  const { error } = await zeroqStorage().remove([key]);
  if (error) throw new Error(`Supabase Storage deletion failed: ${error.message}`);
}
