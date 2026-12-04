/**
 * Public GitHub snapshots (ported from Zoer's backend/src/brandkits/github.ts). Only public
 * github.com repositories, without credentials; the ref resolves to a fixed commit through
 * api.github.com and the archive of exactly that commit comes from codeload.github.com.
 * Requests go through Zoer's `network.fetch` (manifest `networkAllowlist`), which never follows
 * redirects and caps each response at the action's `maxNetworkResponseBytes` (20 MiB).
 */
import { WorkerHostError, type WorkerContext, type WorkerNetworkResponse } from "@zoer/plugin-sdk";
import { BrandkitError } from "./packs";
import { MAX_PACK_BYTES, MAX_PACK_MIB, type BrandSource } from "./model";

export const GITHUB_HOSTS = ["api.github.com", "codeload.github.com"] as const;

export function githubRepository(value: unknown): { owner: string; repo: string } {
  if (typeof value !== "string" || value.length > 500) throw new BrandkitError("Enter a GitHub repository URL or owner/repository.");
  const match = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(value.trim());
  if (!match || [".", ".."].includes(match[2]!)) throw new BrandkitError("Use https://github.com/owner/repository without credentials or query parameters.");
  return { owner: match[1]!, repo: match[2]! };
}

export function githubRef(ref: unknown): string | undefined {
  if (ref === undefined || ref === null || ref === "") return undefined;
  // eslint-disable-next-line no-control-regex -- Git refs cannot contain ASCII controls or whitespace.
  if (typeof ref !== "string" || ref.length > 200 || /[\x00-\x20\x7f]/.test(ref)) throw new BrandkitError("Use a branch, tag or commit without whitespace.");
  return ref;
}

type Fetch = WorkerContext["network"]["fetch"];

/** One GET to api.github.com or codeload.github.com, bounded by `maxBytes`. */
export async function boundedGithubFetch(fetch: Fetch, url: string, maxBytes: number): Promise<WorkerNetworkResponse> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !(GITHUB_HOSTS as readonly string[]).includes(parsed.hostname) || parsed.username || parsed.password || parsed.port) throw new BrandkitError("Unsupported GitHub download address.");
  let response: WorkerNetworkResponse;
  try {
    response = await fetch({ url, headers: { accept: "application/vnd.github+json", "user-agent": "Zoer-Brandkit" } });
  } catch (error) {
    if (error instanceof WorkerHostError && /size limit/i.test(error.message)) throw new BrandkitError(`GitHub download exceeds the ${MAX_PACK_MIB} MiB limit. Upload a smaller ZIP of the brands you need.`, "limit_exceeded");
    throw error;
  }
  if (!response.ok) {
    throw new BrandkitError(response.status === 404 ? "Repository or revision not found. GitHub import currently supports public repositories." : `GitHub returned ${response.status}. Try again after its rate limit resets.`, "github_failed");
  }
  if (response.bytes().byteLength > maxBytes) throw new BrandkitError(maxBytes === MAX_PACK_BYTES ? `GitHub download exceeds the ${MAX_PACK_MIB} MiB limit. Upload a smaller ZIP of the brands you need.` : "GitHub download exceeds the size limit.", "limit_exceeded");
  return response;
}

const json = (response: WorkerNetworkResponse) => {
  try { return response.json<Record<string, unknown>>(); }
  catch { throw new BrandkitError("GitHub returned an unreadable answer.", "github_failed"); }
};

/** Resolves the ref to a commit and downloads that commit's archive. */
export async function downloadGithubLibrary(fetch: Fetch, value: unknown, ref?: unknown) {
  const { owner, repo } = githubRepository(value);
  const requested = githubRef(ref);
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const metadata = json(await boundedGithubFetch(fetch, api, 256 * 1024));
  const requestedRef = requested || metadata.default_branch;
  if (typeof requestedRef !== "string" || !requestedRef) throw new BrandkitError("Repository has no default branch.");
  const commit = json(await boundedGithubFetch(fetch, `${api}/commits/${encodeURIComponent(requestedRef)}`, 2 * 1024 * 1024));
  if (typeof commit.sha !== "string" || !/^[a-f0-9]{40}$/.test(commit.sha)) throw new BrandkitError("GitHub returned an invalid commit.", "github_failed");
  const archive = (await boundedGithubFetch(fetch, `https://codeload.github.com/${owner}/${repo}/zip/${commit.sha}`, MAX_PACK_BYTES)).bytes();
  const source: BrandSource & { kind: "github" } = { kind: "github", label: `${owner}/${repo}`, repository: `https://github.com/${owner}/${repo}`, ref: requestedRef, commit: commit.sha };
  return { archive, source };
}
