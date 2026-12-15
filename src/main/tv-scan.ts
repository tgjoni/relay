// Utility process that runs one SSDP scan for TVs and posts the result back. See discover() in tv.ts.
import { discoverHere } from "./tv";

const port = (process as any).parentPort;
port.once("message", async (e: { data: { timeoutMs: number; unicastTo?: string } }) => {
  const r = await discoverHere(e.data.timeoutMs, e.data.unicastTo).catch(() => []);
  port.postMessage(r);
  process.exit(0);
});
