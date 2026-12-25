import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  createSoloHandler,
  type SoloAdminClient,
  type SoloUserClient,
} from './handler.ts';

const handler = createSoloHandler({
  getEnv: (key) => Deno.env.get(key),
  createUserClient: (url, anonKey, authHeader) =>
    createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
    }) as unknown as SoloUserClient,
  createAdminClient: (url, serviceKey) =>
    createClient(url, serviceKey) as unknown as SoloAdminClient,
});

Deno.serve(handler);
