import type {Database} from "better-sqlite3";
import {postgresDriver,sqliteDriver,type Transaction,type Statement,type Steps} from "./sqlDriver";
import type {PgExecutor} from "./database";

export type Execute<Async extends boolean>=<T>(steps:Steps<T>,write?:boolean)=>Async extends true?Promise<T>:T;

// Log and scheduler callbacks must finish before the next event on SQLite.
// PostgreSQL mutations use a pinned transaction, including single-row writes.
export function syncOperations(db:Database):Execute<false>{
  const driver=sqliteDriver(db);
  return (steps,write)=>{
    if(write) return driver.runSync(steps);
    let step=steps.next();
    while(!step.done) step=steps.next(driver.querySync(step.value));
    return step.value;
  };
}
export function asyncOperations(pg:PgExecutor,transaction?:Transaction):Execute<true>{
  const driver=postgresDriver(pg,transaction);
  return async (steps,write)=>{
    if(write) return driver.run(steps);
    let step=steps.next();
    while(!step.done) step=steps.next(await driver.query(step.value));
    return step.value;
  };
}
export function* rows<T>(stmt:Statement):Steps<T[]>{
  return (yield stmt) as unknown as T[];
}
export function* one<T>(stmt:Statement):Steps<T|undefined>{
  return (yield stmt)[0] as unknown as T|undefined;
}
export function* changed(stmt:Statement):Steps<boolean>{
  return (yield stmt).length===1;
}
export const timestamp=()=>new Date().toISOString().slice(0,19).replace("T"," ");
