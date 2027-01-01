"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** The link for people who already use Tacit. LoginGate asks for sign-in and a project first. */
export default function AppPage() {
  const router = useRouter();
  useEffect(() => router.replace("/"), [router]);
  return null;
}
