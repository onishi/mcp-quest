import { z } from "zod";

export const commitId = z.string().regex(/^[a-f0-9]{40}$/);
export const revisionTaskSchema = z.object({
  taskId: z.string().min(1),
  baseCommit: commitId,
  path: z.string().regex(/^world\/scenarios\/[a-z0-9_]+\.json$/),
  handoff: z.string(),
}).strict();
