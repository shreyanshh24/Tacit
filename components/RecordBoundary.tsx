"use client";

import { Component, type ReactNode } from "react";

// Keep navigation and neighboring records usable if a client renderer throws.
export default class RecordBoundary extends Component<
  { label: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="rounded-lg border border-warning/35 p-3 text-sm">
        Couldn’t display this {this.props.label}.{" "}
        <button type="button" className="underline" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
      </div>
    );
  }
}
