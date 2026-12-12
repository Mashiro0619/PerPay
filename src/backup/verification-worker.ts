import { parentPort, workerData } from "node:worker_threads";
import { verifyBackupRestoreReadiness } from "../database/maintenance.ts";
import { readDatabaseMetadata } from "./metadata.ts";

const { path, options } = workerData as {
  path: string;
  options: Parameters<typeof verifyBackupRestoreReadiness>[1];
};
const metadata = readDatabaseMetadata(path);
if (metadata.status !== "ready") throw new Error("备份缺少管理员或无法读取。");
verifyBackupRestoreReadiness(path, options);
parentPort!.postMessage(true);
