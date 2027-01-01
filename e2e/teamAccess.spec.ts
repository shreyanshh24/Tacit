import {createHash} from "node:crypto";
import {expect,test,type Browser} from "@playwright/test";

const owner=process.env.TEST_SESSION!;
const asha=createHash("sha256").update("asha"+owner).digest("hex");
async function person(browser:Browser,baseURL:string,session:string){
  const context=await browser.newContext({baseURL});
  await context.addCookies([{name:"tacit_session",value:session,url:baseURL}]);
  const page=await context.newPage();
  await page.route("**/*",route=>route.request().url().startsWith(baseURL+"/")?route.continue():route.abort());
  page.on("pageerror",error=>{throw error;});
  return page;
}

test("a teammate signs in, asks to join, is let in and is removed again",async({browser,baseURL})=>{
  test.setTimeout(90_000);
  const boss=await person(browser,baseURL!,owner),guest=await person(browser,baseURL!,asha);

  // The owner makes a code.
  await boss.goto("/settings");
  await boss.getByRole("button",{name:"Create a code"}).click();
  const shown=boss.locator(".project-code");
  await expect(shown).toHaveText(/^TACIT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const code=await shown.innerText();

  // First sign-in: name and role, then join.
  await guest.goto("/");
  await expect(guest.getByRole("heading",{name:"Welcome to Tacit"})).toBeVisible();
  await guest.getByLabel("Your name").fill("Asha R");
  const next=guest.getByRole("button",{name:"Continue"});
  await expect(next).toBeDisabled();
  await guest.getByRole("button",{name:"Engineer"}).click();
  await next.click();
  await expect(guest.getByRole("heading",{name:"Open a project"})).toBeVisible();

  // The wrong role is easy to put right.
  await guest.getByRole("button",{name:"Change name or role"}).click();
  await guest.getByRole("button",{name:"Designer"}).click();
  await guest.getByRole("button",{name:"Save"}).click();
  await expect(guest.getByText(/Asha R, Designer/)).toBeVisible();

  // Only a project manager is offered a new project, and the server agrees.
  await expect(guest.getByRole("button",{name:"Join a project"})).toBeVisible();
  await expect(guest.getByRole("button",{name:"Create a project"})).toHaveCount(0);
  expect((await guest.request.post("/api/projects",{data:{name:"Sneaky"}})).status()).toBe(403);
  await guest.getByLabel(/Project code/).fill("TACIT-2222-2222");
  await guest.getByRole("button",{name:"Ask to join"}).click();
  await expect(guest.getByText(/No project has that code/)).toBeVisible();
  await guest.getByLabel(/Project code/).fill(code.toLowerCase());
  await guest.getByRole("button",{name:"Ask to join"}).click();
  await expect(guest.getByText(/Waiting for the owner/)).toBeVisible();

  // Waiting is not access.
  expect((await guest.request.post("/api/session",{data:{projectId:1}})).status()).toBe(403);
  expect((await guest.request.get("/api/agents/1")).ok()).toBe(false);

  // The owner lets them in. Their screen notices by itself.
  await boss.reload();
  await expect(boss.getByRole("link",{name:"1 person wants to join"})).toBeVisible();
  const requests=boss.getByLabel("Requests to join");
  await expect(requests.getByText("Asha R")).toBeVisible();
  await requests.getByRole("button",{name:"Let in"}).click();
  await expect(boss.getByText(/Members \(2\)/)).toBeVisible();
  await expect(boss.getByRole("link",{name:/to join/})).toHaveCount(0);
  await guest.getByRole("button",{name:/Browser Lab/}).click({timeout:15_000});

  // Agents are shared, chats are not, and other projects stay hidden.
  await expect(guest.getByRole("heading",{name:"What does your project remember?"})).toBeVisible();
  await expect(guest.getByRole("button",{name:"Saved review"})).toHaveCount(0);
  await guest.goto("/agents");
  await expect(guest.getByText("Quality fixture",{exact:true})).toBeVisible();
  const mine=(await (await guest.request.get("/api/projects")).json()).projects;
  expect(mine.map((p:{name:string})=>p.name)).toEqual(["Browser Lab"]);
  expect((await guest.request.post("/api/session",{data:{projectId:2}})).status()).toBe(403);
  expect((await guest.request.get("/api/conversations/1")).ok()).toBe(false);
  expect((await guest.request.delete("/api/agents/1")).status()).toBe(403);
  expect((await guest.request.post("/api/project-team",{data:{action:"code"}})).status()).toBe(403);
  await guest.goto("/settings");
  await expect(guest.getByText(/Members \(2\)/)).toBeVisible();
  await expect(guest.getByText("Project code")).toHaveCount(0);

  // A project they start is theirs, not the owner's.
  await guest.request.put("/api/profile",{data:{name:"Asha R",job:"Project Manager"}});
  const made=await guest.request.post("/api/projects",{data:{name:"Asha side project"}});
  expect(made.ok()).toBe(true);
  const names=async(page:typeof boss)=>(await (await page.request.get("/api/projects")).json()).projects.map((p:{name:string})=>p.name);
  expect(await names(guest)).toContain("Asha side project");
  expect(await names(boss)).not.toContain("Asha side project");
  expect((await guest.request.post("/api/session",{data:{projectId:1}})).ok()).toBe(true);

  // Removal takes effect on the next request.
  await boss.getByRole("button",{name:"Remove",exact:true}).click();
  await boss.getByRole("button",{name:"Remove",exact:true}).click();
  await expect(boss.getByText(/Members \(1\)/)).toBeVisible();
  expect((await guest.request.get("/api/agents/1")).ok()).toBe(false);
  await guest.goto("/");
  await expect(guest.getByRole("heading",{name:"Open a project"})).toBeVisible();

  // An invite needs no approval.
  await boss.getByLabel("Invite by email").fill("Asha@Example.com");
  await boss.getByRole("button",{name:"Invite",exact:true}).click();
  await expect(boss.getByLabel("Open invites")).toContainText("asha@example.com");
  await guest.reload();
  await guest.getByRole("button",{name:"Join",exact:true}).click();
  await expect(guest.getByRole("heading",{name:"What does your project remember?"})).toBeVisible();

  // A failed sign-out says so, and a working one ends the session on the server too.
  await guest.route("**/api/session",route=>route.request().method()==="DELETE"?route.abort():route.fallback());
  await guest.getByRole("button",{name:/account$/}).click();
  await guest.getByRole("button",{name:"Sign out"}).click();
  await expect(guest.getByText(/Could not sign you out/)).toBeVisible();
  await guest.unroute("**/api/session");
  await guest.getByRole("button",{name:"Sign out"}).click();
  // Signed out means back on the public page, with sign-in one click away.
  await expect(guest.getByRole("heading",{name:/Your team's memory/})).toBeVisible();
  await guest.getByRole("banner").getByRole("button",{name:"Sign in"}).click();
  await expect(guest.getByRole("heading",{name:"Sign in to Tacit"})).toBeVisible();
  const old=await browser.newContext({baseURL});
  await old.addCookies([{name:"tacit_session",value:asha,url:baseURL!}]);
  expect((await (await old.request.get("/api/session")).json()).member).toBeNull();
  await old.close();
  await boss.context().close();
  await guest.context().close();
});
