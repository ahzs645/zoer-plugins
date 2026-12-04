// Handler for transcription.status, transcription.settings and transcription.cancel (worker/transcription.js).
import { runWorker } from "@zoer/plugin-sdk";
import { transcriptionAction } from "../broker";

await runWorker(transcriptionAction);
