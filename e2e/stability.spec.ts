import { test, expect, type Page } from "@playwright/test";

test.beforeEach(async ({page,context,baseURL})=>{
  await context.addCookies([{name:"tacit_session",value:process.env.TEST_SESSION!,url:baseURL!}]);
  await page.route("**/*", route=>route.request().url().startsWith(baseURL!+"/") ? route.continue() : route.abort());
  page.on("pageerror", error=>{throw error;});
});

const routes = [
  ["/","Chat","/api/conversations",/could not load conversations/i],
  ["/decisions","Decision log","/api/decisions",/failed to load decisions/i],
  ["/needs-review","Needs Review","/api/source-reviews",/could not load the review list/i],
  ["/activity","Activity","/api/activities",/failed to load activity/i],
  ["/agents","Agents","/api/agents",/could not load agents/i],
  ["/agents/1","Quality fixture","/api/agents/1",/could not load agent/i],
  ["/jira","Jira","/api/projects/jira-connect",/could not load Jira/i],
  ["/settings","Team & members","/api/project-team",/could not load members/i],
] as const;

async function openQueue(page: Page) {
  const panel=page.getByRole("region",{name:"Job queue"});
  const toggle=panel.getByRole("button",{name:/^Job queue/});
  await expect(toggle).toHaveAttribute("aria-expanded","false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded","true");
  return panel;
}

for (const [path,title,api,message] of routes) {
  const heading = path === "/" ? "What does your project remember?" : path === "/agents" ? "Your agents" : title;
  async function expectLoaded(page: Page) {
    await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
    if(path==="/") await expect(page.getByRole("button",{name:"Saved review"})).toBeVisible();
    if(path==="/agents") await expect(page.getByText("Quality fixture",{exact:true})).toBeVisible();
  }
  test(title+" loads", async ({page})=>{
    await page.goto(path);
    await expectLoaded(page);
    await expect(page.getByText("Hidden fixture")).toHaveCount(0);
    if(path==="/") {
      await expect(page.getByText("Saved answer")).toHaveCount(0);
      await page.getByRole("button",{name:"Saved review"}).click();
      await expect(page.getByText("Valid assumption")).toBeVisible();
      await expect(page.getByText(/Some card details/)).toBeVisible();
    }
    if(path==="/agents/1") {
      await expect(page.getByText(/3 passed, 1 failed/)).toBeVisible();
      await expect(page.getByText("Payment boundary")).toBeVisible();
    }
    if(path==="/jira") await expect(page.getByText("Not connected",{exact:true})).toBeVisible();
    if(path==="/activity") await expect(page.getByText(/Nothing yet\. Tell Chat/)).toBeVisible();
    if(path==="/decisions") await expect(page.getByText(/No decisions extracted/)).toBeVisible();
    if(path==="/settings") await expect(page.getByText(/Members \(1\)/)).toBeVisible();
    if(path==="/needs-review") await expect(page.getByText("Reviewed",{exact:true})).toBeVisible();
  });
  test(title+" reports a failed request",async ({page})=>{
    await page.route("**"+api,route=>route.fulfill({status:503,json:{}}));
    await page.goto(path);
    await expect(page.getByText(message).first()).toBeVisible();
    await page.unroute("**"+api);
    await page.reload();
    await expectLoaded(page);
    await expect(page.getByText(message)).toHaveCount(0);
  });
}
test("private routes require a session",async ({page,context})=>{
  await context.clearCookies();
  await page.goto("/agents/1");
  await expect(page.getByText("Sign in to Tacit")).toBeVisible();
  await expect(page.getByText("Quality fixture")).toHaveCount(0);
  expect((await page.request.get("/api/agents/1")).ok()).toBe(false);
});

test("a failed run request offers recovery instead of polling forever",async ({page})=>{
  await page.route("**/api/agents/1/runs/1",route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.goto("/agents/1");
  await page.getByRole("button",{name:"Retry loading run"}).click({timeout:3500});
  await expect(page.getByText("Payment boundary")).toBeVisible();
});

test("navigation, agent list retry and reload preserve access",async ({page})=>{
  await page.route("**/api/agents",route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.goto("/");
  await page.getByRole("link",{name:"Agents",exact:true}).click();
  await page.getByRole("button",{name:/Could not load agents/}).click();
  await page.getByRole("button",{name:"Open",exact:true}).click();
  await expect(page.getByText("Payment boundary")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Payment boundary")).toBeVisible();
});

test("an inaccessible agent redirects to the active project",async ({page})=>{
  await page.goto("/agents/2");
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByText("Hidden fixture")).toHaveCount(0);
});

test("broken message stays isolated from the rest of the conversation",async ({page})=>{
  await page.route("**/api/conversations/1",route=>route.fulfill({json:{messages:[
    {id:1,role:"assistant",content:"Good answer",status:"done"},
    {id:2,role:"assistant",content:"Bad answer",mode:{broken:true},status:"done"},
  ]}}));
  await page.goto("/?conversation=1");
  await expect(page.getByText("Good answer")).toBeVisible();
  await expect(page.getByRole("button",{name:"Try again",exact:true})).toBeVisible();
});

test("project switcher reports unavailable projects and recovers on reopen",async ({page})=>{
  await page.route("**/api/projects",route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.goto("/decisions");
  const toggle=page.getByTitle("Switch project");
  await toggle.click();
  await expect(page.getByText(/Could not load projects/i)).toBeVisible();
  await page.keyboard.press("Escape");
  if(await toggle.getAttribute("aria-expanded")==="true") await toggle.click();
  await toggle.click();
  await expect(page.getByText("Sibling",{exact:true})).toBeVisible();
});

test("new project works without native prompts and keeps the name after a failed save", async ({page}) => {
  await page.addInitScript(() => {
    window.prompt = () => { throw new Error("prompt() is not supported."); };
  });
  await page.goto("/?conversation=1");
  await expect(page.getByText("Saved answer")).toBeVisible();
  const toggle = page.getByTitle("Switch project");
  await toggle.click();
  const add = page.getByRole("button", {name:"New project", exact:true});
  await add.click();
  const name = page.getByRole("textbox", {name:"Project name"});
  await expect(name).toBeFocused();
  await name.fill("   ");
  const create = page.getByRole("button", {name:"Create",exact:true});
  await expect(create).toBeDisabled();
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await add.click();
  await name.fill("Alpha workspace");
  await page.route("**/api/projects", route => route.request().method()==="POST"
    ? route.fulfill({status:503,json:{error:"Try later"}}) : route.fallback());
  await create.click();
  await expect(page.getByText("Try later")).toBeVisible();
  await expect(name).toHaveValue("Alpha workspace");
  await page.unroute("**/api/projects");
  await create.click();
  await expect(toggle).toContainText("Alpha workspace");
  await expect(page).toHaveURL("/");
  await page.reload();
  await expect(toggle).toContainText("Alpha workspace");
  await expect(page.getByText("No conversations yet.")).toBeVisible();
  await expect(page.getByText("Saved answer")).toHaveCount(0);
  await expect(page.getByText(/Could not load this conversation/)).toHaveCount(0);
  await toggle.click();
  await page.getByRole("button",{name:/Browser Lab/}).click();
  await expect(toggle).toContainText("Browser Lab");
});

test("new chat clears a saved answer link across reloads", async ({page})=>{
  await page.goto("/?conversation=1&answer=1#answer-1");
  await expect(page.getByText("Saved answer")).toBeVisible();
  await page.getByRole("button",{name:"+ New chat",exact:true}).click();
  await expect(page).toHaveURL("/");
  await page.reload();
  await expect(page.getByRole("button",{name:"Saved review"})).toBeVisible();
  await expect(page.getByText("Saved answer")).toHaveCount(0);
});

test("the first question in a new chat survives a reload", async ({page})=>{
  await page.route("**/api/chat",route=>route.fulfill({json:{conversationId:1}}));
  await page.goto("/");
  await page.getByPlaceholder(/Ask about your project/).fill("hello");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Saved answer")).toBeVisible();
  await expect(page).toHaveURL("/?conversation=1");
  await page.reload();
  await expect(page.getByText("Saved answer")).toBeVisible();
});

test("both inline citations reopen their own saved text after reload", async ({page})=>{
  await page.goto("/");
  await page.getByRole("button",{name:"Saved review"}).click();
  await expect(page.getByText("Saved answer")).toBeVisible();
  await expect(page).toHaveURL("/?conversation=1");
  await page.reload();
  const dialog = page.getByRole("dialog",{name:"Source document"});
  for (const [id,body] of [["UPLOAD-3","Old plan"],["UPLOAD-4","New plan"]]) {
    await page.getByRole("button",{name:id, exact:true}).click({timeout:3500});
    await expect(dialog.getByText(body,{exact:true})).toBeVisible();
    await dialog.getByRole("button",{name:"Close"}).click();
    await expect(dialog).toBeHidden();
  }
});

test("agent without a repository persists its failure and cannot run a sibling agent",async({page})=>{
  const request=page.request;
  expect((await request.post("/api/agents/2/run")).status()).toBe(404);
  const response=await request.post("/api/agents/1/run");
  expect(response.ok()).toBe(true);
  const {runId}=await response.json();
  expect(runId).toBeGreaterThan(1);
  await expect.poll(async()=>{
    const result=await request.get("/api/agents/1/runs/"+runId);
    return (await result.json()).run;
  }).toMatchObject({status:"failed",log:expect.stringContaining("No GitHub repository assigned"),finished_at:expect.any(String)});
  const monitor=await (await request.get("/api/agents/queue")).json();
  if(monitor.enabled){
    await page.goto("/agents");
    const panel=await openQueue(page);
    await expect(panel).toContainText("Execution service available");
    await expect(panel).toContainText(/only this project/i);
    await expect(panel).toContainText("No GitHub repository assigned");
    await expect(panel).toContainText("Manual");
    await expect(panel).not.toContainText("Hidden fixture");
    await panel.getByRole("button",{name:"Retry",exact:true}).click();
    await expect(panel.getByText(/external actions/i)).toBeVisible();
    await panel.getByRole("button",{name:"Keep original"}).click();
  }
});

test("an open agent card follows queue status without a reload",async({page})=>{
  let status="queued";
  await page.route("**/api/agents/queue",route=>route.fulfill({json:{
    enabled:true,online:1,draining:0,stale:0,queued:status==="queued"?1:0,running:0,
    runs:[{id:9999,agent_id:1,name:"Quality fixture",status,origin:"Automatic · PR watcher"}]
  }}));
  await page.goto("/agents");
  const panel=await openQueue(page);
  await expect(panel).toContainText("Automatic · PR watcher");
  const card=page.locator(".agent-row").filter({hasText:"Quality fixture"});
  await expect(card.getByText("Waiting",{exact:true})).toBeVisible();
  await expect(panel.getByText("queued",{exact:true})).toBeVisible();
  status="done";
  await expect(card.getByText("Done",{exact:true})).toBeVisible({timeout:8500});
  await expect(panel).toContainText("done");
});

test("an unposted review waits for a click and explains a failed post",async({page})=>{
  const pending={kind:"github",pr:7,comment:"Rename this helper."};
  let posted=false,attempts=0;
  await page.route("**/api/agents/1/runs/1",route=>route.fulfill({json:{run:{id:1,status:"done",log:"",tests:[],steps:[],
    result:{summary:"One suggestion.",comment:pending.comment,pending},jira_ref:null,pr_ref:posted?"7":null}}}));
  // The page reloads the run after every attempt, so it counts as posted only once a post succeeds.
  await page.route("**/api/agents/1/runs/1/post",route=>{
    posted=attempts++>0;
    return route.fulfill(posted?{json:{posted:"#7"}}:
      {status:409,json:{error:"The pull request changed after this review. Run the agent again."}});
  });
  await page.goto("/agents/1?runId=1");
  await expect(page.getByText("Not posted yet. Read it below, then post it to pull request 7.")).toBeVisible();
  const button=page.getByRole("button",{name:"Post to GitHub"});
  await button.click();
  await expect(page.getByText(/changed after this review/)).toBeVisible();
  await button.click();
  await expect(page.getByText("Commented on pull request 7")).toBeVisible();
  await expect(button).toHaveCount(0);
});
