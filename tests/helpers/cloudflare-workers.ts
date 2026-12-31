/** Stand-in for the "cloudflare:workers" module so Durable Object classes can run in Node (tests only). */
export class DurableObject<Env = unknown> {
  constructor(protected readonly ctx: unknown, protected readonly env: Env) {}
}
