"use client";

import Image from "next/image";
import Link from "next/link";
import { agentCode, agentColor } from "@/lib/agentColors";
import { demoVideo, maker } from "@/lib/site";
import type { AgentType } from "./agentUi";
import { QuestionForm } from "./AskAccess";
import { useSession } from "./SessionProvider";
import { TacitMark } from "./Sidebar";
import StoneSlot from "./StoneSlot";
import ThemePicker from "./ThemePicker";

const CHAT = [
  { title: "Ask what happened", text: "Who decided this, when, and why? It works the same for last week and last year." },
  { title: "Find what changed", text: "See the decision you follow now, the one it replaced, and the reason for the change." },
  { title: "Test a plan first", text: "Describe what you want to build. Tacit looks at your history and tells you how it could go wrong." },
  { title: "Save a decision", text: "Tell Chat what the team just agreed. It keeps the reason and the people with it." },
];

/** In the order a ticket meets them. */
const AGENTS: { type: AgentType; name: string; job: string; gets: string; does: string; example: string }[] = [
  { type: "scrum", name: "Daily Scrum", job: "Keeps Jira up to date after every standup",
    gets: "The notes or transcript of your standup.",
    does: "Finds each ticket the team talked about, writes its progress update, and picks out any new decisions.",
    example: "PAY-88: Retries are done. Waiting for the staging key from Priya." },
  { type: "tester", name: "Ticket Tester", job: "Checks that a ticket really does what it says",
    gets: "A Jira ticket and the branch with its code.",
    does: "Reads what the ticket asks for, writes tests for it, runs them, and reports pass or fail.",
    example: "PAY-91: 7 tests passed, 1 failed. A refund of zero is accepted." },
  { type: "pr_quality", name: "PR Quality", job: "Reviews code against what your team decided",
    gets: "A pull request on GitHub.",
    does: "Reads the change, suggests improvements, and points out any saved decision the code goes against.",
    example: "Pull request 214 goes against “All integrations use the async queue”." },
  { type: "pr_security", name: "PR Security", job: "Looks for security problems before you merge",
    gets: "A branch to watch, such as main.",
    does: "Reviews new pull requests into that branch and lists each problem, how serious it is, and where it is.",
    example: "High: orders.ts returns an order without checking who owns it." },
];

/** The public page. Anyone can read it. Nothing on it opens a project. */
export default function Landing({ onSignIn, onGetAccess }: { onSignIn: () => void; onGetAccess: () => void }) {
  const { member } = useSession();
  // Someone already signed in came back to read, so every way in leads to the app.
  const enter = member ? <Link href="/" className="button-main">Open Tacit</Link>
    : <button type="button" className="button-main" onClick={onGetAccess}>Get access</button>;
  return (
    <div className="landing">
      <header className="landing-bar">
        <a href="#top" className="landing-brand"><TacitMark /><span>Tacit</span></a>
        <nav aria-label="Main" className="landing-nav">
          <a href="#what">What is Tacit</a>
          <a href="#chat">Chat</a>
          <a href="#agents">Agents</a>
          <a href="#demo">Demo</a>
          <a href="#about">About</a>
          <a href="#contact">Contact</a>
        </nav>
        <div className="landing-tools">
          <ThemePicker />
          {member ? <Link href="/" className="button-quiet">Open Tacit</Link>
            : <button type="button" className="button-quiet" onClick={onSignIn}>Sign in</button>}
        </div>
      </header>

      <main id="top">
        <section className="landing-hero">
          <div>
            <h1>Your team&apos;s memory, and four agents that use it</h1>
            <p className="page-lede">Tacit keeps every decision your team saves, with the reason and the people behind it. Ask about any of them in Chat. The agents use the same memory to update Jira, test tickets and review code.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              {enter}
              <a href="#what" className="button-quiet">See what it does</a>
            </div>
          </div>
          <figure className="grove-figure">
            <StoneSlot className="stone-landing" />
            <figcaption>Each ring is something a team decided. The newest is on the outside.</figcaption>
          </figure>
        </section>

        <section id="what" className="landing-section landing-what">
          <h2 className="archive-heading">What is Tacit?</h2>
          <div>
            <p>Teams decide things all day, in Jira tickets, meetings and pull requests. A year later nobody remembers why, and the person who knew may have left. So people ask the same questions, repeat old mistakes, and write code that goes against what was agreed.</p>
            <p>Tacit is one place that remembers. It reads your Jira tickets and the notes you give it, and saves each decision with its reason, its people and a link to where it came from. Then your whole team can ask about it, and four agents can work from it.</p>
          </div>
        </section>

        <section id="chat" className="landing-section landing-chat">
          <div>
            <h2 className="archive-heading">Chat: ask what happened, and why</h2>
            <dl className="landing-list">
              {CHAT.map(item => <div key={item.title}><dt>{item.title}</dt><dd>{item.text}</dd></div>)}
            </dl>
          </div>
          <figure className="landing-talk">
            <figcaption>An example from a made-up company</figcaption>
            <p className="landing-question">Who decided to cancel the Partner Portal, and why?</p>
            <div className="landing-answer">
              <p>Raj, the VP of Product, made the call in May 2024, with Jane and Priya.</p>
              <p>No partner had finished an integration in six months, and the portal had caused two outages. The team chose to bring partners on by hand instead.</p>
              <p className="landing-source">Source: NIMBUSPAY-4412</p>
            </div>
          </figure>
        </section>

        <section id="agents" className="landing-section">
          <h2 className="archive-heading">Four agents, from standup to merge</h2>
          <p className="page-lede">Each one does a job your team repeats every day, and looks up your saved decisions while it works. You read the result first, and nothing goes to Jira or GitHub until you say so.</p>
          <div className="landing-agents">
            {AGENTS.map(agent => (
              <article key={agent.name}>
                <h3><span className="agent-badge" style={{ backgroundColor: agentColor(agent.type, {}) }} aria-hidden="true">{agentCode(agent.type)}</span>{agent.name}</h3>
                <p className="landing-job">{agent.job}</p>
                <dl>
                  <div><dt>You give it</dt><dd>{agent.gets}</dd></div>
                  <div><dt>What it does</dt><dd>{agent.does}</dd></div>
                  <div><dt>What you get</dt><dd className="landing-output">{agent.example}</dd></div>
                </dl>
              </article>
            ))}
          </div>
        </section>

        <section id="demo" className="landing-section">
          <h2 className="archive-heading">Demo</h2>
          {demoVideo
            ? <iframe className="landing-video" src={demoVideo} title="Tacit demo" allow="fullscreen; picture-in-picture" loading="lazy" />
            : <div className="landing-video landing-soon"><p className="section-heading">The video is coming soon</p>
                <p>Once you have access, you can also open a sample project that is already full of decisions.</p></div>}
        </section>

        <section id="about" className="landing-section landing-about">
          {maker.photo ? <Image src={maker.photo} alt={maker.name} width={176} height={176} />
            : <span className="landing-initials" aria-hidden="true">{maker.name.split(" ").map(word => word[0]).join("").slice(0, 2)}</span>}
          <div>
            <h2 className="archive-heading">Made by {maker.name}</h2>
            <p className="page-lede">{maker.about}</p>
          </div>
        </section>

        <section id="access" className="landing-section landing-access">
          <div>
            <h2 className="archive-heading">Get access</h2>
            <p className="page-lede">Tacit is open to a few teams for now. Sign in with Google and write a line about what you would use it for. I read every request myself.</p>
            <div className="mt-7">{enter}</div>
          </div>
          <div id="contact">
            <h2 className="section-heading">Just have a question?</h2>
            <p className="mb-5 mt-2 text-ink">Write to me at <a className="break-words underline" href={"mailto:" + maker.email}>{maker.email}</a>, find
              me on <a className="underline" href={maker.linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a>, or send it here.</p>
            <QuestionForm />
          </div>
        </section>
      </main>

      <footer className="landing-foot"><span>Tacit</span>{member ? <Link href="/" className="underline">Open Tacit</Link>
        : <button type="button" className="underline" onClick={onSignIn}>Sign in</button>}</footer>
    </div>
  );
}
