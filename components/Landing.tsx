"use client";

import Image from "next/image";
import { useState } from "react";
import { demoVideo, maker } from "@/lib/site";
import { ringRadius } from "@/lib/rings";
import { AccessForm } from "./AskAccess";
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
export default function Landing({ onSignIn }: { onSignIn: () => void }) {
  const [sent, setSent] = useState(false);
  return (
    <div className="landing">
      <header className="landing-bar">
        <a href="#top" className="landing-brand"><TacitMark /><span>Tacit</span></a>
        <nav aria-label="Main" className="landing-nav">
          <a href="#how">How it works</a>
          <a href="#demo">Demo</a>
          <a href="#about">About</a>
          <a href="#access">Access and contact</a>
        </nav>
        <div className="landing-tools">
          <ThemePicker />
          <button type="button" className="button-quiet" onClick={onSignIn}>Sign in</button>
        </div>
      </header>

      <main id="top">
        <section className="landing-hero">
          <div>
            <h1>Know when code drifts from what your team decided</h1>
            <p className="page-lede">Tacit remembers your team&apos;s decisions and the reasons behind them. Then it checks pull requests against them.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="#access" className="button-main">Get access</a>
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
            <h2 className="archive-heading">Get access or say hello</h2>
            <p className="page-lede">Tacit is open to a few teams for now. Tell me about yours, or ask me anything about it. I read every request myself.</p>
          </div>
          {sent ? (
            <div role="status" className="border-y border-line py-6">
              <p className="section-heading">Request sent</p>
              <p className="mt-2 text-ink">I&apos;ll write to you when it is accepted. Then sign in with the same Google email.</p>
            </div>
          ) : <AccessForm onSent={() => setSent(true)} />}
        </section>
      </main>

      <footer className="landing-foot"><span>Tacit</span><button type="button" className="underline" onClick={onSignIn}>Sign in</button></footer>
    </div>
  );
}
