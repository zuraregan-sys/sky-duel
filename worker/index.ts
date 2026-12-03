import { Arena } from './arena';

export { Arena };

export interface Env {
  ARENA: DurableObjectNamespace;
  ASSETS: { fetch: (req: Request) => Promise<Response> };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
      const room = env.ARENA.get(env.ARENA.idFromName('sky-duel-main'));
      return room.fetch(req);
    }
    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, name: 'sky-duel', now: Date.now() });
    }
    return env.ASSETS.fetch(req);
  },
};
