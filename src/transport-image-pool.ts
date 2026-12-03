import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { inspectImageHeader } from "./image-validation.ts";
import { MAX_DECODE_PIXELS, type CodecJob, type CodecResult } from "./transport-image-policy.ts";

// The production build embeds a standalone CJS worker (including both codecs).
// In the source tree Node executes the equivalent .ts module directly.
declare const __SFL_CODEC_WORKER__: string | undefined;
const MAX_WORKERS = Math.min(3, Math.max(1, availableParallelism() - 1));
const MAX_WAITING = 12;
// Limit simultaneous working sets, not just the compressed input queue and thread count.
const MAX_ACTIVE_PIXELS = MAX_DECODE_PIXELS;
const MAX_QUEUED_BYTES = 64 * 1024 * 1024;

interface Request {
  job: CodecJob;
  pixels: number;
  deadline: number;
  timer: NodeJS.Timeout;
  resolve: (result: CodecResult) => void;
}
interface Slot { worker: Worker; current?: Request; retiring?: boolean }
const slots = new Set<Slot>();
const queue: Request[] = [];
let queuedBytes = 0;
const failure = (reason: "timeout" | "encode_failed" | "too_large"): CodecResult => ({ ok: false, reason, attemptCount: 0 });

function finish(request: Request, result: CodecResult) {
  clearTimeout(request.timer);
  request.resolve(result);
}

function retire(slot: Slot, reason: "timeout" | "encode_failed") {
  if (slot.retiring) return;
  slot.retiring = true;
  if (slot.current) finish(slot.current, failure(reason));
  // Keep this slot counted until exit; timeouts must not oversubscribe the machine.
  void slot.worker.terminate().catch(() => {});
}

function createSlot(): Slot {
  const worker = typeof __SFL_CODEC_WORKER__ === "string"
    ? new Worker(__SFL_CODEC_WORKER__, { eval: true, execArgv: [] })
    : new Worker(new URL("./transport-image-worker.ts", import.meta.url));
  const slot: Slot = { worker };
  slots.add(slot);
  worker.on("message", (result: CodecResult) => {
    if (!slot.current || slot.retiring) return;
    const current = slot.current;
    finish(current, performance.now() > current.deadline ? failure("timeout") : result);
    slot.current = undefined;
    worker.unref();
    dispatch();
  });
  worker.on("error", () => retire(slot, "encode_failed"));
  worker.on("messageerror", () => retire(slot, "encode_failed"));
  worker.once("exit", () => {
    if (slot.current && !slot.retiring) finish(slot.current, failure("encode_failed"));
    slots.delete(slot);
    dispatch();
  });
  worker.unref();
  return slot;
}

function dequeue(index: number) {
  const request = queue.splice(index, 1)[0]!;
  queuedBytes -= request.job.sourceBytes.byteLength;
  return request;
}

function dispatch() {
  while (queue.length) {
    const active = [...slots];
    const activePixels = active.reduce((sum, s) => sum + (s.current?.pixels ?? 0), 0);
    if (activePixels + queue[0]!.pixels > MAX_ACTIVE_PIXELS) return;
    let slot = active.find(slot => !slot.current && !slot.retiring);
    if (!slot && slots.size >= MAX_WORKERS) return;
    const request = dequeue(0);
    if (performance.now() >= request.deadline) { finish(request, failure("timeout")); continue; }
    try { slot ??= createSlot(); }
    catch { finish(request, failure("encode_failed")); continue; }
    slot.current = request;
    slot.worker.ref(); // A pending CLI job alone must keep the process alive.
    try {
      // Retain caller ownership; transfer only an exact private copy, not a pooled Node buffer.
      const sourceBytes = Uint8Array.from(request.job.sourceBytes);
      slot.worker.postMessage({ ...request.job, sourceBytes }, [sourceBytes.buffer]);
    } catch { retire(slot, "encode_failed"); }
  }
}

/** Release idle workers after a service closes. This process-wide pool may also serve other
 * service instances: never terminate their running jobs or discard queued work. New calls
 * may create fresh workers; there is no permanent process-global "closed" state. */
export async function closeTransportImagePool(): Promise<void> {
  if (queue.length) return;
  const stopping: Promise<number>[] = [];
  for (const slot of slots) {
    if (slot.current || slot.retiring) continue;
    slot.retiring = true; // dispatch must not assign another job during terminate().
    stopping.push(slot.worker.terminate());
  }
  await Promise.all(stopping);
}

export function runCodec(job: CodecJob, timeoutMs: number): Promise<CodecResult> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.resolve(failure("timeout"));
  if (job.sourceBytes.byteLength > MAX_QUEUED_BYTES) return Promise.resolve(failure("too_large"));
  if (queue.length >= MAX_WAITING || queuedBytes + job.sourceBytes.byteLength > MAX_QUEUED_BYTES) {
    return Promise.resolve(failure("timeout"));
  }
  const header = inspectImageHeader(job.sourceBytes);
  if (!header) return Promise.resolve({ ok: false, reason: "unreadable", attemptCount: 0 });
  const pixels = header.width * header.height;
  if (!header.pixelsSafe || pixels > MAX_ACTIVE_PIXELS) {
    return Promise.resolve({ ok: false, reason: "unsafe_pixels", attemptCount: 0 });
  }
  const deadline = performance.now() + timeoutMs;
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      const waiting = queue.indexOf(request);
      if (waiting >= 0) { finish(dequeue(waiting), failure("timeout")); dispatch(); }
      else {
        const slot = [...slots].find(slot => slot.current === request);
        if (slot) retire(slot, "timeout");
      }
    }, timeoutMs);
    const request = { job, pixels, deadline, timer, resolve };
    queuedBytes += job.sourceBytes.byteLength;
    queue.push(request);
    dispatch();
  });
}
