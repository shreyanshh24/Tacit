import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";
import { vectorSql,rankVectors } from "./vectorStore.mjs";

const db = new Database(workerData, { readonly: true, fileMustExist: true });
const candidates = db.prepare(vectorSql);
parentPort.on("message", ({ vector, limit, project }) => {
  parentPort.postMessage(rankVectors(candidates.iterate(project),vector,limit));
});
