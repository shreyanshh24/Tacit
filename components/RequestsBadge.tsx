"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { onTeamChange, projectTeam } from "@/lib/projectTeam";

/** Tells the owner that someone is waiting to be let in. */
export default function RequestsBadge() {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => projectTeam(controller.signal).then(t => setWaiting(t.owner?.requests.length ?? 0)).catch(() => {});
    void load();
    const timer = setInterval(load, 60_000), stop = onTeamChange(load);
    return () => { controller.abort(); clearInterval(timer); stop(); };
  }, []);
  if (!waiting) return null;
  const rest = `${waiting === 1 ? "person wants" : "people want"} to join`;
  return <Link href="/settings" className="requests-badge" aria-label={`${waiting} ${rest}`}>{waiting}<span className="hidden sm:inline">&nbsp;{rest}</span></Link>;
}
