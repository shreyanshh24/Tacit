import {hosted} from "./hosted";
import type {AccessStatus,Gate} from "./accessStore";

export class AiLimitError extends Error {
  constructor(){super("You have used today's AI limit. It resets at midnight UTC (5:30 am in India).");}
}

/** The people who run this site. Set in the server's settings, never from a page. */
export function isAdmin(email:string|null|undefined){
  const admins=(process.env.TACIT_ADMIN_EMAILS ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  return hosted() && !!email && admins.includes(email.trim().toLowerCase());
}
export const accepted=(email:string,status:AccessStatus)=>status==="accepted" || isAdmin(email);

/**
 * May this person open this project? The sample is for accepted people. Any other
 * project follows its owner, so a team never waits for the site's admin.
 */
export function mayOpen(gate:Gate){
  if(gate.status==="removed" && !isAdmin(gate.email)) return false;
  return gate.sample?accepted(gate.email,gate.status):accepted(gate.owner,gate.ownerStatus);
}

/** Model calls one person may cause in a day. A Chat question uses about two. */
export function dailyAiLimit(){
  const set=Number(process.env.TACIT_DAILY_AI);
  return Number.isSafeInteger(set) && set>0?set:60;
}
export const REVIEW_COST=4;
