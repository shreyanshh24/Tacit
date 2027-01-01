"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useSession } from "./SessionProvider";
import StoneSlot from "./StoneSlot";
import { MAX_DRIFTS, pickRings, ringRadius, type RingDecision } from "@/lib/rings";
import { headline } from "@/lib/agentRows";

export interface Conflict {
  key: string; agentId: number; runId: number; pr: number; repo: string; change: string;
  decisionId: number; decisionTitle: string; code: string; when: string;
}

// Long text reads better small than as a headline.
const long = (text?: string) => text && text.length > 130 ? "" : undefined;

/** Each ring is a decision. A line that leaves its ring is code that goes against it. */
export default function ConflictRings({ conflicts, changes, decisions, compared, reviewed, waiting, onCheck, working }: {
  conflicts: Conflict[]; changes: number; decisions: RingDecision[]; compared: number; reviewed: number;
  /** Open pull requests with no PR Quality agent. */
  waiting: { number: number; title: string }[]; onCheck: (pr: number) => void; working: boolean;
}) {
  const router = useRouter();
  const { sample } = useSession();
  const [picked, setPicked] = useState("");
  const [hovered, setHovered] = useState(-1);
  const current = conflicts.find(c => c.key === picked) ?? conflicts[0];
  const decision = decisions.find(d => d.id === current?.decisionId);
  const decided = decision?.decision ?? current?.decisionTitle ?? "";
  const rings = useMemo(() => pickRings(decisions, conflicts.map(c => c.decisionId)), [decisions, conflicts]);
  const marks = conflicts.map(c => ({ ...c, ring: rings.findIndex(r => r.id === c.decisionId) })).filter(c => c.ring >= 0).slice(0, MAX_DRIFTS);
  const drifts = marks.map(m => ({ radius: ringRadius(m.ring, rings.length), on: m.key === current?.key }));
  const shown = rings[hovered];
  const spotlight = shown ?? rings.at(-1);
  const pulls = (n: number) => n + (n === 1 ? " pull request" : " pull requests");
  return (
    <section aria-label="Conflicts with your decisions" className="grove">
      <div className="grove-words">
        <h1 className="archive-heading">{headline(changes, compared, reviewed)}</h1>
        {current ? (
          <>
            {conflicts.length > 1 && (
              <div role="group" aria-label="Choose a conflict" className="grove-tabs">
                {conflicts.map(c => (
                  <button key={c.key} type="button" aria-pressed={c.key === current.key} onClick={() => setPicked(c.key)}>{c.change}</button>
                ))}
              </div>
            )}
            <div aria-live="polite" className="grove-pair">
              <div key={current.key} className="grove-swap">
                <p>You decided</p>
                <blockquote data-long={long(decided)}>{decided}</blockquote>
                <p className="text-danger">The code</p>
                <blockquote data-long={long(current.code)} className="text-danger">{current.code}</blockquote>
                {decision?.supersededBy != null && <p className="text-warning">This decision has changed since the review. Run it again.</p>}
                <p>{conflicts.length === 1 && current.change + ". "}Pull request {current.pr}{current.when && ", checked " + current.when}</p>
              </div>
            </div>
            <div className="grove-actions">
              <Link className="button-main" href={`/agents/${current.agentId}?runId=${current.runId}`}>Open the review</Link>
              {current.repo && !sample && <a href={`https://github.com/${current.repo}/pull/${current.pr}`} target="_blank" rel="noreferrer">GitHub</a>}
              <Link href={"/decisions?decision=" + current.decisionId}>See the decision</Link>
            </div>
          </>
        ) : (
          <>
            <p className="page-lede">{compared ? `${pulls(compared)} checked against your decisions, with no conflicts.`
              : reviewed ? `${pulls(reviewed)} reviewed, but ${reviewed === 1 ? "it did not match" : "none matched"} a decision you saved.`
              : decisions.length ? "Pick a pull request and Tacit will check it against what your team decided."
              : "Start by telling Chat about a decision your team made. Then Tacit can check pull requests against it."}</p>
            {!decisions.length && <div className="grove-actions"><Link className="button-main" href="/">Open Chat</Link></div>}
            {spotlight && (
              <div className="grove-pair grove-calm">
                <div key={spotlight.id} className="grove-swap">
                  <p>{shown && shown !== rings.at(-1) ? "You decided" : "Your latest decision"}</p>
                  <blockquote data-long={long(spotlight.decision)}>{spotlight.decision}</blockquote>
                </div>
                <Link href={"/decisions?decision=" + spotlight.id}>See the decision</Link>
              </div>
            )}
            {waiting.length > 0 && (
              <div className="grove-waiting">
                <h2>{waiting.length === 1 ? "1 open pull request not checked" : `${waiting.length} open pull requests not checked`}</h2>
                <ul>
                  {waiting.slice(0, 3).map(pr => (
                    <li key={pr.number}>
                      <span className="text-muted">#{pr.number}</span>
                      <span className="min-w-0 flex-1 truncate" title={pr.title}>{pr.title}</span>
                      <button type="button" className="agent-row-action" aria-label={`Check pull request ${pr.number}`} onClick={() => onCheck(pr.number)}>Check</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
      <figure className="grove-figure">
        <StoneSlot className="stone-agents" rings={rings.length || 9} active={hovered >= 0 && shown ? hovered : -1} drifts={drifts} pace={working ? 4 : 1}
          onHover={rings.length ? setHovered : undefined}
          onPick={rings.length ? ring => router.push("/decisions?decision=" + rings[ring].id) : undefined}>
          {marks.map((m, i) => (
            <button key={m.key} type="button" data-drift={i} className="ring-label" aria-pressed={m.key === current?.key} title={m.change}
              aria-label={`Pull request ${m.pr}: ${m.change}`} onClick={event => { event.stopPropagation(); setPicked(m.key); }}>
              Pull request {m.pr}
            </button>
          ))}
        </StoneSlot>
        {rings.length > 0 && <figcaption>{shown ? <strong>{shown.title || shown.decision.slice(0, 80)}</strong>
          : "Each ring is a decision you made. The newest is on the outside."}</figcaption>}
      </figure>
    </section>
  );
}
