import {createRequire} from "node:module";
import {seed} from "./browserSeed.mjs";
import {resolve,basename} from "node:path";
if (!process.env.TEST_SESSION || !basename(process.cwd()).startsWith("tacit-browser-")) throw Error("Expected isolated browser workspace");
const {getDb} = createRequire(import.meta.url)(resolve("lib/db.ts"));
const db = getDb();
await seed((sql,values)=>values?db.prepare(sql).run(...values):db.exec(sql),process.env.TEST_SESSION);
if (process.env.EVAL_CHAT === "1") {
  const require = createRequire(import.meta.url);
  const { seedEvaluation } = require("../scripts/evalSeed.ts");
  await seedEvaluation(db);
}
db.close();
