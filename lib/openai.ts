import type { ModelAdapter } from "./llm";
import type { ReportUsage } from "./aiUsage";
import { CHAT_BUDGET_MS, GeminiBudget } from "./geminiBudget";

type ResponseBody = {
  status?: string;
  output?: {type:string;content?:{type:string;text?:string}[]}[];
  usage?: {input_tokens:number;output_tokens:number;total_tokens:number;
    input_tokens_details?:{cached_tokens?:number}};
};

function record(body: ResponseBody, report: ReportUsage) {
  const usage = body.usage;
  if (usage) report({
    inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens, cached: !!usage.input_tokens_details?.cached_tokens,
  });
}

class ProviderError extends Error {}

async function request(prompt:string, system:string|undefined, stream:boolean,
  signal:AbortSignal, report:ReportUsage) {
  const key = process.env.OPENAI_API_KEY?.trim();
  const model = process.env.OPENAI_MODEL?.trim();
  if (!key || !model) throw new ProviderError("Set OPENAI_API_KEY and OPENAI_MODEL on the server.");
  report({model});
  const response = await fetch("https://api.openai.com/v1/responses", {
    method:"POST", signal, redirect:"error", cache:"no-store",
    headers: {Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body: JSON.stringify({
      model, input:prompt, stream, store:false, max_output_tokens:2048,
      instructions: stream ? system : [system,"Return only a valid JSON object."].filter(Boolean).join("\n"),
      ...(!stream && {text:{format:{type:"json_object"}}}),
    }),
  });
  if (!response.ok) throw new ProviderError("OpenAI request failed (HTTP "+response.status+").");
  return response;
}

// Decode UTF-8 across network boundaries and dispatch only complete SSE events.
async function* events(body:ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) return;
      const frames = (pending+decoder.decode(value,{stream:true})).split(/\r?\n\r?\n/);
      pending = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line=>line.startsWith("data:"))
          .map(line=>line.slice(5)).join("\n").trim();
        if (data && data !== "[DONE]") yield JSON.parse(data);
      }
    }
  } finally {
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export const openai: ModelAdapter = {
  chatBudget: started => new GeminiBudget(CHAT_BUDGET_MS,started,"OpenAI"),
  friendlyError(error) {
    if (error instanceof ProviderError) return error.message;
    if (error instanceof Error && /TimeoutError|AbortError/.test(error.name)) return "OpenAI timed out. Please try again.";
    return "OpenAI could not complete the request. Please try again.";
  },
  async generateJSON(prompt,system,opts,report) {
    const signal = AbortSignal.timeout(Math.max(1,Math.ceil(opts.timeoutMs ?? 60_000)));
    const response = await request(prompt,system,false,signal,report);
    const body:ResponseBody = await response.json();
    record(body,report);
    if (body.status !== "completed") throw new ProviderError("OpenAI response incomplete.");
    const text = body.output?.filter(item=>item.type==="message")
      .flatMap(item=>item.content ?? []).filter(part=>part.type==="output_text")
      .map(part=>part.text).join("");
    if (!text) throw new ProviderError("OpenAI returned no JSON.");
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProviderError("Expected a JSON object.");
    return value;
  },
  async *streamText(prompt,system,opts,report) {
    const timeout = AbortSignal.timeout(Math.max(1,Math.ceil(opts.timeoutMs ?? CHAT_BUDGET_MS)));
    const controller = new AbortController();
    try {
      const response = await request(prompt,system,true,AbortSignal.any([timeout,controller.signal]),report);
      if (!response.body) throw new ProviderError("OpenAI response incomplete.");
      let emitted = false;
      for await (const event of events(response.body)) {
        if (event.type === "response.output_text.delta" && typeof event.delta === "string" && event.delta) {
          emitted = true;
          yield event.delta;
        }
        if (["response.completed","response.incomplete","response.failed","error"].includes(event.type)) {
          if (event.response) record(event.response,report);
          if (event.type === "response.completed" && event.response?.status === "completed" && emitted) return;
          break;
        }
      }
      throw new ProviderError("OpenAI response incomplete.");
    } finally {
      controller.abort();
    }
  },
};
