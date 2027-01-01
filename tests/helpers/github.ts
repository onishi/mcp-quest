/**
 * A GitHub stand-in backed by a real bare repository, so blobs, trees and commits get their real
 * IDs. `lose` drops the reply of a request after GitHub has already carried it out.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";

interface Pull {
  number: number;
  html_url: string;
  state: string;
  draft: boolean;
  title: string;
  body: string;
  created_at: string;
  head: { ref: string };
  base: { ref: string };
}

export function fakeGitHub(directory: string, source: string, now: () => number) {
  const store = join(directory, "github.git");
  execFileSync("git", ["clone", "-q", "--bare", source, store], { stdio: "pipe" });
  const git = (args: string[], input?: string, env: Record<string, string> = {}) => execFileSync("git", args, {
    cwd: store, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GIT_INDEX_FILE: join(store, "api-index"), ...env },
  }).trim();
  const read = (args: string[]) => {
    try {
      return git(args);
    } catch {
      return null;
    }
  };
  const pulls: Pull[] = [];
  const requests: { method: string; path: string; authorization: string | null }[] = [];
  const hooks: { lose?: (method: string, path: string) => boolean; status?: (method: string, path: string) => number | undefined; before?: (method: string, path: string) => void } = {};
  const sha = (ref: string) => read(["rev-parse", "--verify", "-q", `refs/heads/${ref}`]);

  const handle = (method: string, path: string, query: URLSearchParams, body: any): [number, unknown] => {
    if (method === "GET" && path.startsWith("/git/ref/heads/")) {
      const found = sha(path.slice("/git/ref/heads/".length));
      return found ? [200, { object: { sha: found } }] : [404, {}];
    }
    if (method === "GET" && path.startsWith("/git/commits/")) {
      const commit = path.slice("/git/commits/".length);
      return [200, { sha: commit, message: git(["show", "-s", "--format=%B", commit]), tree: { sha: git(["rev-parse", `${commit}^{tree}`]) } }];
    }
    if (method === "POST" && path === "/git/blobs") return [201, { sha: git(["hash-object", "-w", "--stdin"], body.content) }];
    if (method === "POST" && path === "/git/trees") {
      git(["read-tree", body.base_tree]);
      for (const item of body.tree) git(["update-index", "--add", "--cacheinfo", `${item.mode},${item.sha},${item.path}`]);
      return [201, { sha: git(["write-tree"]) }];
    }
    if (method === "POST" && path === "/git/commits") {
      const { author, committer } = body;
      const commit = git(["commit-tree", body.tree, ...body.parents.flatMap((parent: string) => ["-p", parent])], body.message, {
        GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_AUTHOR_DATE: author.date,
        GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email, GIT_COMMITTER_DATE: committer.date,
      });
      return [201, { sha: commit, message: body.message, tree: { sha: body.tree } }];
    }
    if (method === "POST" && path === "/git/refs") {
      const name = body.ref.slice("refs/heads/".length);
      if (sha(name)) return [422, {}];
      git(["update-ref", body.ref, body.sha]);
      return [201, {}];
    }
    if (method === "PATCH" && path.startsWith("/git/refs/heads/")) {
      const name = path.slice("/git/refs/heads/".length);
      if (body.force || read(["merge-base", "--is-ancestor", sha(name)!, body.sha]) === null) return [422, {}];
      git(["update-ref", `refs/heads/${name}`, body.sha]);
      return [200, {}];
    }
    if (method === "GET" && path === "/pulls") {
      const head = query.get("head")?.split(":")[1];
      return [200, pulls.filter((pull) => !head || pull.head.ref === head).reverse()];
    }
    if (method === "POST" && path === "/pulls") {
      if (pulls.some((pull) => pull.state === "open" && pull.head.ref === body.head)) return [422, {}];
      const number = pulls.length + 101;
      const pull = {
        number, html_url: `https://github.example/pull/${number}`, state: "open", draft: body.draft, title: body.title, body: body.body,
        created_at: new Date(now()).toISOString(), head: { ref: body.head }, base: { ref: body.base },
      };
      pulls.push(pull);
      return [201, pull];
    }
    if (method === "PATCH" && path.startsWith("/pulls/")) {
      const pull = pulls.find((item) => item.number === Number(path.slice("/pulls/".length)))!;
      Object.assign(pull, body);
      return [200, pull];
    }
    return [500, {}];
  };

  const fetcher = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method!;
    const path = url.pathname.replace("/repos/owner/game", "");
    requests.push({ method, path, authorization: new Headers(init.headers).get("authorization") });
    hooks.before?.(method, path);
    const forced = hooks.status?.(method, path);
    if (forced) return Response.json({ message: "secret detail from GitHub" }, { status: forced });
    const [status, reply] = handle(method, path, url.searchParams, init.body ? JSON.parse(init.body as string) : undefined);
    if (hooks.lose?.(method, path)) throw new TypeError("socket closed");
    return Response.json(reply, { status });
  }) as unknown as typeof fetch;

  return {
    fetcher, git, pulls, hooks, sha,
    writes: () => requests.filter((request) => request.method !== "GET").map((request) => `${request.method} ${request.path}`),
    requests,
  };
}
