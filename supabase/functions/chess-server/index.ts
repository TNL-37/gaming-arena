import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  createChessHandler,
  type ChessAdminClient,
  type ChessUserClient,
} from './handler.ts';

const handler = createChessHandler({
  getEnv: (key) => Deno.env.get(key),
  createUserClient: (url, anonKey, authHeader) =>
    createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
    }) as unknown as ChessUserClient,
  createAdminClient: (url, serviceKey) =>
    createClient(url, serviceKey) as unknown as ChessAdminClient,
});

Deno.serve(handler);
