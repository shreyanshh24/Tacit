// What every form a visitor can fill in needs. The database caps the lists too.

const tries=new Map<string,number[]>();
/** Five tries an hour from one address. Each server counts for itself. */
export function tooMany(req:Request,now=Date.now()){
  const from=req.headers.get("x-real-ip")??req.headers.get("x-forwarded-for")?.split(",")[0].trim()??"unknown";
  const recent=(tries.get(from)??[]).filter(t=>now-t<3_600_000);
  if(tries.size>5000) tries.clear();
  tries.set(from,[...recent,now]);
  return recent.length>=5;
}

/** One line of plain text, never longer than max. */
export const clean=(value:unknown,max:number)=>typeof value==="string"
  ?value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g," ").trim().slice(0,max):"";
