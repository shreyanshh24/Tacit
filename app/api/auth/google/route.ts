import { OAuth2Client } from "google-auth-library";
import { cookies } from "next/headers";
import { liveDb } from "@/lib/workspaceDb";
import { cookieOptions, hashToken, newToken, signInGoogle } from "@/lib/session";

const verifier = new OAuth2Client();
const challengeCookie = "tacit_google_challenge";
const headers = { "Cache-Control": "no-store" };
const unavailable = () => Response.json({ error: "Google sign-in is not configured." }, { status: 503, headers });
const denied = () => Response.json({ error: "Google sign-in failed or expired. Please try again." }, { status: 401, headers });

export async function GET() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) return unavailable();
  const store = await cookies();
  const browser = newToken();
  const nonce = newToken();
  await liveDb().issue(hashToken(store.get(challengeCookie)?.value ?? ""),hashToken(browser),nonce,Date.now());
  store.set(challengeCookie,browser,{...cookieOptions,maxAge:300});
  return Response.json({clientId,nonce},{headers});
}

export async function POST(req: Request) {
  const audience = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!audience) return unavailable();
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return denied();
  const store = await cookies();
  const browser = store.get(challengeCookie)?.value;
  if (!browser) return denied();
  const challenge = await liveDb().challenge(hashToken(browser),Date.now());
  const body = await req.json().catch(() => null);
  if (!challenge || typeof body?.credential !== "string" || !body.credential || body.credential.length > 16384) return denied();
  try {
    const ticket = await verifier.verifyIdToken({ idToken: body.credential, audience });
    const user = ticket.getPayload();
    if (!user?.sub || !user.email || user.email_verified !== true || user.nonce !== challenge) return denied();
    // Only a verified matching response can claim this attempt, exactly once.
    if (!await liveDb().claim(hashToken(browser),challenge,Date.now())) return denied();
    store.delete(challengeCookie);
    await signInGoogle(user.sub,user.email,user.name?.trim() || user.email);
    return Response.json({ok:true},{headers});
  } catch {
    return denied();
  }
}
