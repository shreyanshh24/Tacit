"use client";

import Image from "next/image";
import Link from "next/link";
import { demoVideo, maker } from "@/lib/site";
import { ringRadius } from "@/lib/rings";
import { QuestionForm } from "./AskAccess";
import { useSession } from "./SessionProvider";
import { TacitMark } from "./Sidebar";
import StoneSlot from "./StoneSlot";
import ThemePicker from "./ThemePicker";

const RINGS = 9;
const DRIFT = [{ radius: ringRadius(6, RINGS), on: true }];
const STEPS = [
  { title: "Save the decision", text: "Bring in your Jira tickets, or tell Chat what the team agreed. Tacit keeps the decision, the reason and who made it." },
  { title: "Ask about it later", text: "Ask why something was built the way it was. Every answer links to the ticket or note it came from." },
  { title: "Check new code", text: "Tacit reads a pull request and compares it with what you decided. If the code goes the other way, it tells you which decision and why." },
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
          <a href="#how">How it works</a>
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
            <h1>Know when code drifts from what your team decided</h1>
            <p className="page-lede">Tacit remembers your team&apos;s decisions and the reasons behind them. Then it checks pull requests against them.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              {enter}
              <a href="#how" className="button-quiet">See how it works</a>
            </div>
          </div>
          <figure className="grove-figure">
            <StoneSlot className="stone-landing" rings={RINGS} drifts={DRIFT}>
              <span data-drift={0} className="ring-label" aria-hidden="true">Pull request 214</span>
            </StoneSlot>
            <figcaption>Each ring is a decision. The bright line is code leaving the one it should follow.</figcaption>
          </figure>
        </section>

        <section className="landing-example" aria-label="Example of a conflict">
          <p className="text-muted">An example from a made-up company</p>
          <div className="landing-pair">
            <div>
              <h2>The team decided</h2>
              <blockquote>No code may wait on an outside service in a critical path.</blockquote>
            </div>
            <div className="text-danger">
              <h2>The new code</h2>
              <blockquote>Checkout waits for the tax service to answer before it takes the payment.</blockquote>
            </div>
          </div>
        </section>

        <section id="how" className="landing-section">
          <h2 className="archive-heading">How it works</h2>
          <ol className="landing-steps">
            {STEPS.map(step => <li key={step.title}><h3 className="section-heading">{step.title}</h3><p>{step.text}</p></li>)}
          </ol>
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
            <h2 className="section-heading mb-4">Just have a question?</h2>
            <QuestionForm />
          </div>
        </section>
      </main>

      <footer className="landing-foot"><span>Tacit</span>{member ? <Link href="/" className="underline">Open Tacit</Link>
        : <button type="button" className="underline" onClick={onSignIn}>Sign in</button>}</footer>
    </div>
  );
}
