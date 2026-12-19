import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const PROJECT = "acme_shop";
export const TOKEN = "fake-token";

interface Failure {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

/** An issue as `api/issues/search` returns it, on one line of `src/price.ts`. */
export function rawIssue(key: string, line: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    rule: "typescript:S1854",
    severity: "MAJOR",
    component: `${PROJECT}:src/price.ts`,
    textRange: { startLine: line, endLine: line, startOffset: 0, endOffset: 5 },
    flows: [],
    message: "Remove this useless assignment.",
    type: "CODE_SMELL",
    ...more,
  };
}

/** An issue as `api/issues/search` returns it after its fix: SonarQube Cloud has `issueStatus` besides the older fields. */
export function closedIssue(key: string): Record<string, unknown> {
  return rawIssue(key, 3, { status: "CLOSED", resolution: "FIXED", issueStatus: "FIXED" });
}

/** A hotspot as `api/hotspots/search` returns it, on one line of `src/price.ts`. */
export function rawHotspot(key: string, line: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    component: `${PROJECT}:src/price.ts`,
    project: PROJECT,
    securityCategory: "auth",
    vulnerabilityProbability: "HIGH",
    status: "TO_REVIEW",
    line,
    message: 'Make sure this hard-coded password is not used in production.',
    author: "dev@example.com",
    creationDate: "2026-12-18T20:00:00+0000",
    updateDate: "2026-12-18T20:00:00+0000",
    textRange: { startLine: line, endLine: line, startOffset: 6, endOffset: 14 },
    flows: [],
    ruleKey: "typescript:S2068",
    messageFormattings: [],
    ...more,
  };
}

function page<T>(items: readonly T[], searchParams: URLSearchParams): { paging: Record<string, number>; items: T[] } {
  const [index, size] = [Number(searchParams.get("p") ?? "1"), Number(searchParams.get("ps") ?? "100")];
  return { paging: { pageIndex: index, pageSize: size, total: items.length }, items: items.slice((index - 1) * size, index * size) };
}

/** A SonarQube Web API on the loopback interface, with one project that has a `main` branch. */
export class FakeSonar {
  /** Analysed commits of `main`, newest first. */
  main: string[] = [];
  /** Analysed head commit per pull request. */
  readonly pulls = new Map<number, string>();
  issues: Record<string, unknown>[] = [];
  /** Issues of any status, found by key with `issues=`. */
  known: Record<string, unknown>[] = [];
  /** Hotspots to review on new code of `main`, in all files. */
  hotspots: Record<string, unknown>[] = [];
  gate: unknown = { status: "OK", conditions: [] };
  /** The reply of `users/current`. */
  user: unknown = { isLoggedIn: true, login: "night-owl", name: "Night Owl" };
  /** The reply of `navigation/component` for the project, an internal API. */
  component: unknown = { key: PROJECT, autoscanEnabled: false, badgeToken: "badge-token" };
  /** Answers for the next requests, used up one by one. `hang` never answers, `drop` hangs up. */
  readonly failures: (Failure | "hang" | "drop")[] = [];
  readonly requests: URL[] = [];
  /** Replaces the whole reply of an endpoint. */
  readonly replies = new Map<string, unknown>();
  url = "";
  readonly #server = createServer((request, response) => {
    this.#handle(request, response);
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${String((this.#server.address() as AddressInfo).port)}/api`;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? "", this.url);
    this.requests.push(url);
    const failure = this.failures.shift();
    if (failure === "hang") return;
    if (failure === "drop") {
      request.socket.destroy();
      return;
    }
    if (failure !== undefined) {
      response.writeHead(failure.status, failure.headers).end(failure.body);
      return;
    }
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401).end();
      return;
    }
    const reply = this.#answer(url);
    response.writeHead(reply === undefined ? 404 : 200);
    response.end(JSON.stringify(reply ?? { errors: [{ msg: "Component not found" }] }));
  }

  #answer({ pathname, searchParams }: URL): unknown {
    const endpoint = pathname.replace("/api/", "");
    const replaced = this.replies.get(endpoint);
    if (replaced !== undefined) return replaced;
    if (endpoint === "users/current") return this.user;
    if (endpoint === "navigation/component") return searchParams.get("component") === PROJECT ? this.component : undefined;
    const keys = searchParams.get("issues");
    if (endpoint === "issues/search" && keys !== null) {
      const wanted = new Set(keys.split(","));
      const { paging, items } = page(this.known.filter(({ key }) => wanted.has(String(key))), searchParams);
      return { total: paging["total"], p: paging["pageIndex"], ps: paging["pageSize"], paging, effortTotal: 0, issues: items, components: [], facets: [] };
    }
    const project = searchParams.get("project") ?? searchParams.get("projectKey") ?? searchParams.get("componentKeys");
    if (project !== PROJECT) return undefined;
    const pull = searchParams.get("pullRequest");
    switch (endpoint) {
      case "project_analyses/search":
        if (searchParams.get("branch") !== "main") return undefined;
        return { analyses: this.main.map((revision) => ({ key: "a", date: "2026-12-18T20:00:00+0000", revision })) };
      case "project_pull_requests/list":
        return {
          pullRequests: [...this.pulls].map(([number, sha]) => ({
            key: String(number),
            analysisDate: "2026-12-18T20:00:00+0000",
            commit: { sha },
          })),
        };
      case "qualitygates/project_status":
        return pull !== null && !this.pulls.has(Number(pull)) ? undefined : { projectStatus: this.gate };
      case "issues/search": {
        const [page, size] = [Number(searchParams.get("p")), Number(searchParams.get("ps"))];
        const issues = this.issues.slice((page - 1) * size, page * size);
        return { paging: { pageIndex: page, pageSize: size, total: this.issues.length }, issues };
      }
      case "hotspots/search": {
        // SonarQube Cloud has no `branch` here: it reads the main branch.
        if (searchParams.has("branch") || searchParams.has("pullRequest")) return undefined;
        const files = new Set((searchParams.get("files") ?? "").split(","));
        const inFiles = this.hotspots.filter(({ component }) => files.has(String(component).slice(PROJECT.length + 1)));
        const { paging, items } = page(inFiles, searchParams);
        return { paging, hotspots: items, components: [{ key: `${PROJECT}:src/price.ts`, qualifier: "FIL", path: "src/price.ts" }] };
      }
      default:
        return undefined;
    }
  }
}
