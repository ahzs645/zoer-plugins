// Handler for both search actions (manifest: worker/search.js).
import { runWorker } from "@zoer/plugin-sdk";
import { search } from "../search";

await runWorker(search);
