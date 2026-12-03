import { parentPort } from "node:worker_threads";
import { encodeJob } from "./transport-image-codec.ts";
import type { CodecJob } from "./transport-image-policy.ts";

const port = parentPort;
if (!port) throw new Error("image codec requires a worker port");
port.on("message", (job: CodecJob) => {
  const result = encodeJob(job);
  if (!result.ok) return port.postMessage(result);
  // Never transfer a pooled Buffer or unrelated bytes from its backing store.
  const bytes = Uint8Array.from(result.bytes);
  port.postMessage({ ...result, bytes }, [bytes.buffer]);
});
