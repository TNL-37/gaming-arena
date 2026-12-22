import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  createChatHandler,
  type ChatAdminClient,
  type ChatUserClient,
} from './handler.ts';

const handler = createChatHandler({
  getEnv: (key) => Deno.env.get(key),
  createUserClient: (url, anonKey, authHeader) =>
    createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
    }) as unknown as ChatUserClient,
  createAdminClient: (url, serviceKey) =>
    createClient(url, serviceKey) as unknown as ChatAdminClient,
  fetchFn: fetch,
});

Deno.serve(handler);