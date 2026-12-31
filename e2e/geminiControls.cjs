// Preloaded only on the isolated evaluation server. Ordinary prompts use real Gemini.
if (process.env.EVAL_CHAT !== "1" || !process.env.TEST_SESSION) throw Error("Expected evaluation server");
const originalFetch = globalThis.fetch;
const calls = new Map();
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url ?? String(input);
  const probe = url.startsWith("https://generativelanguage.googleapis.com/") &&
    typeof init?.body === "string" && init.body.match(/TACIT_CONTROL_(RECOVER|STALL)/)?.[1];
  if (!probe) {
    const result = await originalFetch(input, init);
    if (process.env.EVAL_USAGE && result.ok && url.startsWith("https://generativelanguage.googleapis.com/")) {
      // Independently inspect the final provider counters without printing content or keys.
      void result.clone().text().then(body => {
        const lines = body.split("\n").filter(line => line.startsWith("data:"));
        const responses = lines.length ? lines.map(line => JSON.parse(line.slice(5))) : [JSON.parse(body)];
        const usage = responses.filter(r => r.usageMetadata).at(-1)?.usageMetadata;
        if (usage) console.info("Gemini counters",JSON.stringify({
          input:usage.promptTokenCount, output:usage.candidatesTokenCount,
          thinking:usage.thoughtsTokenCount, total:usage.totalTokenCount, cached:usage.cachedContentTokenCount,
        }));
      }).catch(() => console.warn("Gemini counters unavailable"));
    }
    return result;
  }
  const attempt = (calls.get(probe) ?? 0) + 1;
  calls.set(probe,attempt);
  console.info("Controlled Gemini request",probe,attempt);
  if (attempt === 1) {
    if (probe === "STALL") await new Promise(done => setTimeout(done,4000));
    return new Response("{}", {status:503});
  }
  if (probe === "STALL") {
    return new Promise((_,reject) => init.signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));
  }
  const data = {candidates:[{content:{role:"model",parts:[{text:"Controlled recovery"}]}}]};
  return new Response("data: "+JSON.stringify(data)+"\n\n",{headers:{"content-type":"text/event-stream"}});
};
