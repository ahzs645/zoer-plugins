// Handler for transcription.status, transcription.settings and transcription.cancel (worker/transcription.js).
import { runWorker } from "@zoer/plugin-sdk";
import { transcriptionAction } from "../broker";
import { networkClient, stdioLineTransport } from "../worker-network";

const transport = stdioLineTransport();
let network: ReturnType<typeof networkClient> | undefined;
await runWorker(async context => {
  network ??= networkClient(transport, context.request);
  return transcriptionAction(network)(context);
}, transport);
