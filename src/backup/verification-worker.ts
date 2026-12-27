import { parentPort, workerData } from "node:worker_threads";
import { verifyBackupRestoreReadiness, type RestoreRequirements } from "./inspection.ts";

const { path, options } = workerData as { path: string; options: RestoreRequirements };
verifyBackupRestoreReadiness(path, { ...options, requireInitialized: true });
parentPort!.postMessage(true);
