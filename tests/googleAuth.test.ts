import { generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

const jar = new Map<string,string>();
const options = new Map<string,Record<string,unknown>>();
mock.module("next/headers", { namedExports: { cookies: async () => ({
  get: (name: string) => jar.has(name) ? {value:jar.get(name)} : undefined,
  set(name: string, value: string, opts: Record<string,unknown>) { jar.set(name,value); options.set(name,opts); },
  delete(name: string) { jar.delete(name); },
}) } });
const { db, close } = openSqliteFixture();
after(close);
process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
delete process.env.TACIT_DEMO_MODE;
db.exec(`INSERT INTO teams(id,name) VALUES(100,'Legacy');
  INSERT INTO members(id,team_id,name,email) VALUES(100,100,'Legacy','same@example.org');
  INSERT INTO projects(id,team_id,name) VALUES(100,100,'Private');`);
const forged = { teamId: 100, memberId: 100, projectId: 100 };
const req = (body: unknown) => new Request("http://localhost/api/session", {
  method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(body),
});

test("a browser cannot sign in using demo IDs or enumerate workspaces", async () => {
  jar.set("tacit_session", JSON.stringify(forged));
  const session = await import("../app/api/session/route");
  assert.equal((await (await session.GET()).json()).member, null);
  assert.equal((await session.POST(req(forged))).status, 401);
  const teams = await import("../app/api/teams/route");
  assert.equal((await teams.GET()).status, 403);
  const members = await import("../app/api/teams/[id]/members/route");
  assert.equal((await members.GET(req({}), {params:Promise.resolve({id:"100"})})).status,403);
});

test("missing Google configuration stays locked and never enables demo identity selection", async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  try {
    const session = await import("../app/api/session/route");
    assert.equal((await session.POST(req(forged))).status,401);
    const google = await import("../app/api/auth/google/route");
    assert.equal((await google.GET()).status,503);
  } finally { process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com"; }
});

test("Google rejects invalid, unverified, stale and replayed credentials and isolates accounts", async t => {
  const google = await import("../app/api/auth/google/route");
  const session = await import("../app/api/session/route");
  const { OAuth2Client } = await import("google-auth-library");
  t.mock.method(OAuth2Client.prototype, "getFederatedSignonCertsAsync", async () => ({certs:{}}));
  const start = async () => (await (await google.GET()).json()).nonce;
  let nonce = await start();
  const login = (credential: string) => google.POST(req({credential}));
  assert.equal((await login("not-a-token")).status,401);
  t.mock.method(OAuth2Client.prototype,"verifyIdToken", async ({audience,idToken}: {audience:string;idToken:string}) => {
    assert.equal(audience,process.env.GOOGLE_CLIENT_ID);
    return {getPayload: () => ({sub:idToken,email:"same@example.org",name:"Tester",
      email_verified:idToken!=="unverified",nonce:idToken==="wrong"?"other":nonce})};
  });
  for (const bad of ["unverified","wrong"]) {
    nonce = await start();
    assert.equal((await login(bad)).status,401);
  }
  assert.equal(db.prepare("SELECT count(*) FROM teams").pluck().get(),1);
  nonce = await start();
  const old = new Map(jar);
  assert.equal((await login("alice")).status,200);
  const token = jar.get("tacit_session")!;
  assert.equal(options.get("tacit_session")?.httpOnly,true);
  assert.ok(token.length >= 40 && !token.includes("alice"));
  const current = async () => (await (await session.GET()).json()).session;
  const alice = await current();
  assert.ok(alice.memberId && alice.teamId !== 100);
  assert.equal((await session.POST(req(forged))).status,403);
  assert.equal((await session.POST(req({projectId:100}))).status,403);
  db.prepare("INSERT INTO projects(id,team_id,name) VALUES(200,?,'Mine')").run(alice.teamId);
  assert.equal((await session.POST(req({projectId:200}))).status,200);
  assert.equal((await current()).projectId,200);
  for (const [key,value] of old) jar.set(key,value);
  assert.equal((await login("alice")).status,401);
  jar.set("tacit_session",token+"x");
  assert.equal((await current()).memberId,null);
  jar.set("tacit_session",token);
  await session.DELETE();
  jar.set("tacit_session",token);
  assert.equal((await current()).memberId,null);
  nonce=await start();
  assert.equal((await login("bob")).status,200);
  assert.notEqual((await current()).teamId,alice.teamId);
  assert.equal((await session.POST(req({projectId:200}))).status,403);
  nonce=await start();
  assert.equal((await login("alice")).status,200);
  assert.equal((await current()).memberId,alice.memberId);
  db.exec("UPDATE auth_sessions SET expires_at=0");
  assert.equal((await current()).memberId,null);
});

test("signed-out requests cannot read activity, captures or individual discussions", async () => {
  jar.clear();
  const activity = await import("../app/api/activities/route");
  const capture = await import("../app/api/capture/route");
  const comments = await import("../app/api/activities/[id]/comments/route");
  const tags = await import("../app/api/activities/[id]/tags/route");
  const params = Promise.resolve({id:"1"});
  assert.equal((await activity.GET()).status,401);
  assert.equal((await capture.GET()).status,401);
  assert.equal((await comments.GET(req({}),{params})).status,404);
  assert.equal((await tags.GET(req({}),{params})).status,404);
});

test("an expired Google challenge fails before verification", async () => {
  const google = await import("../app/api/auth/google/route");
  await google.GET();
  db.exec("UPDATE login_challenges SET expires_at=0");
  assert.equal((await google.POST(req({credential:"expired"}))).status,401);
});

test("the real Google verifier checks signatures, issuer and audience against a local test certificate", async t => {
  const { OAuth2Client } = await import("google-auth-library");
  const google = await import("../app/api/auth/google/route");
  const { privateKey,publicKey } = generateKeyPairSync("rsa",{modulusLength:2048});
  t.mock.method(OAuth2Client.prototype,"getFederatedSignonCertsAsync", async () => ({
    certs: { fixture: publicKey.export({ type: "spki", format: "pem" }) },
  }));
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  async function submit(overrides: object, corrupt = false) {
    const { nonce, clientId } = await (await google.GET()).json();
    const now = Math.floor(Date.now()/1000);
    const header = encode({kid:"fixture",alg:"RS256"});
    const payload = encode({nonce,sub:"local-fixture",email:"test@example.com",email_verified:true,
      aud:clientId,iss:"https://accounts.google.com",iat:now,exp:now+3600,...overrides});
    const message = header + "." + payload;
    const signature = sign("sha256",Buffer.from(message),privateKey);
    if (corrupt) signature[0] ^= 1;
    return (await google.POST(req({credential:message+"."+signature.toString("base64url")}))).status;
  }
  assert.equal(await submit({aud:"foreign-client"}),401);
  assert.equal(await submit({iss:"https://example.org"}),401);
  assert.equal(await submit({},true),401);
  assert.equal(await submit({}),200);
});

test("a stale tab cannot consume the latest Google sign-in after logout", async t => {
  const google = await import("../app/api/auth/google/route");
  const session = await import("../app/api/session/route");
  const { OAuth2Client } = await import("google-auth-library");
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async ({idToken}: {idToken:string}) => ({
    getPayload: () => ({sub:"returning", email:"returning@example.org", email_verified:true, nonce:idToken}),
  }));
  const start = async () => (await (await google.GET()).json()).nonce;
  const submit = async (credential:string) => (await google.POST(req({credential}))).status;
  assert.equal(await submit(await start()), 200);
  await session.DELETE();
  const stale = await start();
  const current = await start();
  assert.equal(await submit(stale), 401);
  assert.equal(await submit(current), 200);
  assert.equal(await submit(current), 401);
  await session.DELETE();
});
