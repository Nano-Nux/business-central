/**
 * Reads made at the same moment go to the server as one call: the lists a form
 * needs, or the eight lists of a repair ticket. A server without that call gets
 * the single calls as before.
 */
import { ApiError } from "./api";
import type { ApiEnvelope } from "./types";

type Fetch = <T>(path: string) => Promise<ApiEnvelope<T>>;
type Waiting = {
  path: string;
  resolve: (value: ApiEnvelope<unknown>) => void;
  reject: (reason: unknown) => void;
};
type Answer = {
  path: string;
  status: number;
  body?: ApiEnvelope<unknown> & {
    error?: { code?: string; message?: string; fields?: Record<string, string> };
  };
};

/** Screens start their reads within a few milliseconds of each other. */
const GATHER_MS = 12;
const MAX_READS = 40;
/** The address of one request has to stay well below what servers accept. */
const MAX_QUERY = 1_800;
const RETRY_UNSUPPORTED_MS = 10 * 60_000;

const ID = "[0-9a-fA-F-]{36}";
const BATCHABLE = new RegExp(
  `^/(catalog/(categories|brands|attributes)|catalog/attributes/${ID}/options|units|unit-conversions` +
    `|inventory/locations|inventory/stock-conversion-rules|payment-types|payment-type-categories` +
    `|pricing/price-lists(/${ID}/prices)?|promotions(/${ID}/(codes|products))?|shops(/${ID}/deliveries)?` +
    `|customers|roles|users|services/(catalog|categories|prices|forms/definitions)` +
    `|services/orders/${ID}(/(items|appointments|notes|billings))?|repairs/(devices|presets)` +
    `|repairs/orders/${ID}(/(work-items|payments|refunds|images|diagnostics|parts|approvals|warranties))?)` +
    `(\\?|$)`,
);

export function batchableRead(path: string) {
  return BATCHABLE.test(path);
}

let waiting: Waiting[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let unsupportedUntil = 0;

export function resetBatchReads() {
  waiting = [];
  if (timer) clearTimeout(timer);
  timer = null;
  unsupportedUntil = 0;
}

function alone(item: Waiting, fetch: Fetch) {
  fetch<unknown>(item.path).then(item.resolve, item.reject);
}

async function together(items: Waiting[], fetch: Fetch) {
  if (items.length === 1) return alone(items[0], fetch);
  const query = new URLSearchParams(items.map((item) => ["get", item.path]));
  let answers: unknown;
  try {
    answers = (await fetch<unknown>(`/batch?${query}`)).data;
  } catch (reason) {
    // Without a connection the single calls cannot succeed either.
    if (!(reason instanceof ApiError)) return items.forEach((item) => item.reject(reason));
    if (reason.status === 404 || reason.status === 405)
      unsupportedUntil = Date.now() + RETRY_UNSUPPORTED_MS;
  }
  if (!Array.isArray(answers) || answers.length !== items.length)
    return items.forEach((item) => alone(item, fetch));
  items.forEach((item, index) => {
    const answer = answers[index] as Answer | undefined;
    if (answer?.path !== item.path || !answer.body) return alone(item, fetch);
    if (answer.status >= 200 && answer.status < 300) return item.resolve(answer.body);
    // The same error as the single call would have given.
    if (answer.status >= 500) return alone(item, fetch);
    item.reject(
      new ApiError(
        answer.status,
        answer.body.error?.code ?? "REQUEST_FAILED",
        answer.body.error?.message ?? "Something went wrong. Please try again.",
        answer.body.error?.fields,
      ),
    );
  });
}

function flush(fetch: Fetch) {
  const items = waiting;
  waiting = [];
  timer = null;
  let group: Waiting[] = [];
  let length = 0;
  for (const item of items) {
    const size = encodeURIComponent(item.path).length + 5;
    if (group.length > 0 && (group.length === MAX_READS || length + size > MAX_QUERY)) {
      void together(group, fetch);
      group = [];
      length = 0;
    }
    group.push(item);
    length += size;
  }
  if (group.length > 0) void together(group, fetch);
}

export function batchedRead<T>(path: string, fetch: Fetch): Promise<ApiEnvelope<T>> {
  if (Date.now() < unsupportedUntil) return fetch<T>(path);
  return new Promise((resolve, reject) => {
    waiting.push({
      path,
      resolve: resolve as (value: ApiEnvelope<unknown>) => void,
      reject,
    });
    if (!timer) timer = setTimeout(() => flush(fetch), GATHER_MS);
  });
}
